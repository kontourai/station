/**
 * An automation that targets a conversation reaches that conversation's
 * engine: scheduler run -> thread inbox -> dispatch -> engine prompt.
 *
 * Real pieces: the `BuiltinScheduler` over a SQLite `SchedulerLedger`, the
 * `ScheduledConversationRuns` runner with the ports production gives it
 * (`runtime-routes.ts`), the `ThreadInboxDelivery` wired as the check-back
 * dispatch test wires it, the `OrchestrationService` over a SQLite
 * `EventStore`, and the engine adapters themselves. Only each engine's child
 * process is faked (`adapter-conformance-fixtures.ts`): ACP, and Codex as
 * the native-engine case.
 *
 * What this pins: a targeted run never touches the Station-engine turn
 * adapter, the engine receives the framed prompt with the "since last
 * successful run" watermark, the run settles from the turn's own terminal,
 * and a restart between the inbox hand-off and settlement yields exactly one
 * turn.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { automationRunClientTurnId } from '@kontourai/station-contracts/scheduler';
import {
  INTERNAL_SESSION_READ_SCOPE,
  parseHostedTenantRegistry,
  sessionReadAuthorityFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  type ConformanceEngine,
  createConformanceEngine,
} from '../../../providers/__tests__/adapter-conformance-fixtures.js';
import { FakeAcpProcess } from '../../../providers/__tests__/fake-acp-process.js';
import { AcpAdapter } from '../../../providers/adapters/acp-adapter.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { createNotificationRoutes } from '../../../routes/operations/notifications.js';
import { createSchedulerRoutes } from '../../../routes/operations/scheduler.js';
import { createAttentionRoutes } from '../../../routes/orchestration/attention.js';
import { composeAgentSchedule } from '../../../runtime/routes/agent-schedule-composition.js';
import { inboxPlacementStartPort } from '../../../runtime/routes/conversation-start-ports.js';
import type { ACPProcess } from '../../acp/acp-process.js';
import { NotificationService } from '../../notifications/notification-service.js';
import { FileConversationAcknowledgementStore } from '../../orchestration/conversation-acknowledgement-store.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { OrchestrationService } from '../../orchestration/orchestration-service.js';
import { ACTIVE_TURN_FOLD_METHODS } from '../../orchestration/session-lifecycle-service.js';
import { ThreadInboxDelivery } from '../../orchestration/thread-inbox.js';
import { AttentionProjectionService } from '../../projects/attention-projection.js';
import { BuiltinScheduler } from '../builtin-scheduler.js';
import {
  automationRunMessage,
  readScheduledTurnTerminal,
  readStoredPersonWait,
  readStoredScheduledTurnTerminal,
  SCHEDULED_TURN_TERMINAL_METHODS,
  SCHEDULED_TURN_TERMINAL_READ_LIMIT,
  ScheduledConversationRuns,
} from '../scheduled-conversation-runs.js';
import { createSchedulerLedger } from '../scheduler-ledger.js';

const makeTempDir = trackTempDirs();

const THREAD = 'automation-target-chat';
const OWNER = 'human:local:operator';
const SHARED_READER = 'human:device:report-reader';
const JOB = 'repo-digest';
const JOB_LABEL = 'Weekly repo digest';
const PROMPT = 'Summarize what changed in the repository.';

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

/**
 * The ACP engine as the check-back dispatch test builds it: a connection
 * whose command exists, so the adapter's prerequisite check passes, and a
 * faked child process.
 */
function createAcpEngine(): ConformanceEngine & {
  fail(message: string): void;
} {
  let child: FakeAcpProcess | undefined;
  const adapter = new AcpAdapter({
    getConnections: async () => [
      {
        id: 'conformance',
        name: 'Scripted Fake',
        command: process.execPath,
        args: [],
        enabled: true,
      },
    ],
    logger: { debug: () => {}, warn: () => {}, error: () => {} },
    processFactory: (opts) => {
      child = new FakeAcpProcess(opts);
      return child as unknown as ACPProcess;
    },
  });
  return {
    adapter,
    inputs: () => child?.promptContents ?? [],
    complete: () => child?.resolvePrompt('end_turn'),
    fail: (message: string) => child?.rejectPrompt(new Error(message)),
    // The engine's reply, as the chat records it.
    say: (text: string) =>
      child?.client.sessionUpdate({
        sessionId: child.sessionId!,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text },
        },
      } as never),
    cleanup: async () => {
      child?.resolvePrompt('cancelled');
      await adapter.stopAll();
    },
  } as unknown as ConformanceEngine & { fail(message: string): void };
}

/** The prompt text an engine received, whatever its wire shape. */
function promptText(input: unknown): string {
  const parts = Array.isArray(input)
    ? input
    : ((input as { input?: unknown[] }).input ?? []);
  return (parts as Array<{ text?: string }>)
    .map((part) => part.text ?? '')
    .join('');
}

describe.each([
  {
    engineName: 'acp' as const,
    startMetadata: { connectionId: 'conformance' },
  },
  { engineName: 'codex' as const, startMetadata: {} },
])(
  'a targeted automation on a $engineName chat reaches the engine',
  ({ engineName, startMetadata }) => {
    let tmp: string;
    let previousStationHome: string | undefined;
    let store: EventStore;
    let bus: EventBus;
    let service: OrchestrationService;
    let engine: ConformanceEngine;
    let failAcpPrompt: ((message: string) => void) | undefined;
    let inbox: ThreadInboxDelivery;
    let stationTurns: { invoke: ReturnType<typeof vi.fn> };
    const schedulers: BuiltinScheduler[] = [];

    beforeEach(() => {
      tmp = makeTempDir(`automation-${engineName}-`);
      previousStationHome = process.env.STATION_HOME;
      process.env.STATION_HOME = join(tmp, 'home');
      mkdirSync(process.env.STATION_HOME, { recursive: true });
      store = new EventStore(join(tmp, 'orchestration.sqlite'));
      bus = new EventBus();
      const acp = engineName === 'acp' ? createAcpEngine() : undefined;
      engine = acp ?? createConformanceEngine('codex', tmp);
      failAcpPrompt = acp?.fail;
      const adapter = engine.adapter;
      // The Codex process is scripted; host CLI and login do not participate.
      if (engineName === 'codex')
        vi.spyOn(adapter, 'getPrerequisites').mockResolvedValue([]);
      service = new OrchestrationService({
        adapterRegistry: {
          register() {},
          get: (provider: string) =>
            provider === engineName ? adapter : undefined,
          list: () => [adapter],
        } as unknown as IProviderAdapterRegistry,
        eventBus: bus,
        eventStore: store,
        personalConversationAccess: {
          canRead: (reader: string, owner: string) =>
            reader === SHARED_READER && owner === OWNER,
          ownerIds: (reader: string) =>
            reader === SHARED_READER ? [OWNER] : undefined,
        },
        resolveSessionAgent: async (input: unknown) => ({
          ...(input as object),
          agent: { slug: 'ops-bot' },
        }),
        logger: { debug: vi.fn(), warn: vi.fn() },
      } as never);
      inbox = new ThreadInboxDelivery({
        store: store.threadInboxStore(),
        foldEvents: (threadId) =>
          store
            .listEventsByMethods(threadId, ACTIVE_TURN_FOLD_METHODS)
            .map((stored) => ({
              sequence: stored.sequence,
              event: stored.payload,
            })),
        headSequence: (threadId) =>
          store.readSessionInventoryHighWater(threadId),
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
        mayContinue: (_conversationId, userId) => userId === OWNER,
        deviceMaySend: () => true,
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
            const event = (frame.data as { event?: CanonicalRuntimeEvent })
              ?.event;
            if (frame.event === 'orchestration:event' && event)
              listener({ threadId: event.threadId, method: event.method });
          }),
        logger: { warn: vi.fn() },
        retryDelaysMs: [20, 50, 100],
      });
      inbox.start();
      stationTurns = { invoke: vi.fn() };
    });

    afterEach(async () => {
      for (const scheduler of schedulers.splice(0)) await scheduler.stop();
      inbox.stop();
      await inbox.idle();
      await engine.cleanup();
      await service.shutdown();
      store.close();
      if (previousStationHome === undefined) delete process.env.STATION_HOME;
      else process.env.STATION_HOME = previousStationHome;
    });

    /** A scheduler process over the shared ledger directory. */
    const startScheduler = (
      notificationService?: NotificationService,
      runLimitMs?: number,
    ) => {
      const scheduler = new BuiltinScheduler({
        ledger: createSchedulerLedger({ directory: join(tmp, 'scheduler') }),
        turnAdapter: stationTurns as never,
        notificationService,
        conversationRuns: new ScheduledConversationRuns({
          submit: (input) => inbox.submit(input),
          entry: (conversationId, key) => inbox.entry(conversationId, key),
          withdraw: (conversationId, key, userId) =>
            inbox.cancelQueued(conversationId, [key], userId).length > 0,
          personWait: (sessionId) => readStoredPersonWait(store, sessionId),
          waitsForPerson: (conversationId) =>
            readStoredPersonWait(
              store,
              service.currentConversationSessionId(conversationId),
            ).waitingSince !== undefined,
          turnTerminal: (sessionId, turnId) =>
            readStoredScheduledTurnTerminal(store, sessionId, turnId),
          startDedicated: async () => {
            throw new Error('not a dedicated target');
          },
          isIndeterminateStart: () => false,
          pollMs: 10,
          ...(runLimitMs ? { deadlineMs: runLimitMs } : {}),
        }),
      });
      schedulers.push(scheduler);
      return scheduler;
    };

    const methods = () =>
      store.listEvents(THREAD).map((row) => row.payload.method);
    const prompts = () => engine.inputs().map(promptText);

    const startChat = async () => {
      await service.dispatch(
        {
          type: 'startSession',
          input: {
            threadId: THREAD,
            provider: engineName,
            cwd: tmp,
            ...(engineName === 'codex' ? { modelId: 'test-model' } : {}),
            metadata: { ...startMetadata, userId: OWNER },
          },
        },
        { userId: OWNER },
      );
      await waitFor(
        methods,
        (seen) => seen.includes('session.started'),
        'session.started',
      );
    };

    const addAutomation = async (scheduler: BuiltinScheduler) => {
      await scheduler.addJob({
        name: JOB,
        displayName: JOB_LABEL,
        schedule: { kind: 'every', everyMs: 60 * 60_000 },
        prompt: PROMPT,
        target: { kind: 'conversation', conversationId: THREAD },
        createdBy: { userId: OWNER },
      });
    };

    test('the run lands in the chat as a framed Station turn and settles from that turn', async () => {
      await startChat();
      expect(
        await store.bindProjectTaskRoomExecution({
          projectId: 'project-1',
          taskId: 'task-1',
          sessionId: THREAD,
        }),
      ).toEqual({ kind: 'bound' });
      const scheduler = startScheduler();
      await addAutomation(scheduler);

      const firstRun = scheduler.runJob(JOB);
      await waitFor(prompts, (seen) => seen.length === 1, 'the first run');
      expect(prompts()[0]).toContain(
        automationRunMessage({
          jobLabel: JOB_LABEL,
          prompt: PROMPT,
          lastSuccessAt: undefined,
        }),
      );
      // The chat reads the name a person gave the automation: never its slug,
      // and never a run state the chat outlives ("is running").
      expect(prompts()[0]).toContain(JOB_LABEL);
      expect(prompts()[0]).not.toContain(JOB);
      expect(prompts()[0]).not.toMatch(/is running/);
      // The Station-engine adapter is never the path for a targeted job.
      expect(stationTurns.invoke).not.toHaveBeenCalled();
      // Still running: the run waits on the turn, not on the hand-off.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(
        store.listEvents(THREAD).map((row) => row.payload.method),
      ).not.toContain('turn.completed');
      engine.complete();
      await expect(firstRun).resolves.toMatchObject({ outcome: 'completed' });

      const [firstLog] = await scheduler.getJobLogs(JOB);
      expect(firstLog).toMatchObject({ success: true, state: 'completed' });
      // It is Station's turn under the run's own key.
      const started = store
        .listEvents(THREAD)
        .map((row) => row.payload)
        .filter((event) => event.method === 'turn.started');
      expect(started).toHaveLength(1);
      expect(started[0]).toMatchObject({
        clientOrigin: { actor: { kind: 'internal' } },
        // #4512: an Automation's run, though Station sent it into a
        // Task-bound chat (which an internal entry would read as Task work).
        dispatchOrigin: 'automation',
      });
      expect(
        inbox
          .list(THREAD)
          .map((entry) => entry.clientTurnId)
          .every((key) => key?.startsWith('scheduler:')),
      ).toBe(true);

      // The next run's prompt carries the first run's success as its watermark.
      const lastSuccessAt = (await scheduler.listJobs())[0]!.lastSuccessAt;
      expect(lastSuccessAt).toBe(firstLog!.completedAt);
      const secondRun = scheduler.runJob(JOB);
      await waitFor(prompts, (seen) => seen.length === 2, 'the second run');
      expect(prompts()[1]).toContain(`Last successful run: ${lastSuccessAt}.`);
      engine.complete();
      await expect(secondRun).resolves.toMatchObject({ outcome: 'completed' });
    });

    test('runs that wait behind another one are taken out at their limit and never pile up', async () => {
      const notices = new NotificationService(bus, join(tmp, 'home'), 999_999);
      await startChat();
      // The chat works on something else, for longer than a run may wait.
      await service.dispatch(
        {
          type: 'sendTurn',
          input: { threadId: THREAD, input: 'my own long piece of work' },
        },
        { userId: OWNER },
      );
      await waitFor(prompts, (seen) => seen.length === 1, 'my own turn');
      const scheduler = startScheduler(notices, 150);
      await addAutomation(scheduler);
      for (let run = 0; run < 3; run += 1)
        await expect(scheduler.runJob(JOB)).resolves.toMatchObject({
          outcome: 'failed',
          message: expect.stringContaining('still busy'),
        });
      const logs = await scheduler.getJobLogs(JOB);
      expect(logs.map((log) => log.skipped)).toEqual([
        'chat-busy',
        'chat-busy',
        'chat-busy',
      ]);
      // Withdrawn for good: nothing of them is left to be sent.
      expect(inbox.list(THREAD).map(({ state }) => state)).toEqual([
        'cancelled',
        'cancelled',
        'cancelled',
      ]);
      // Nobody is told three times that nothing happened, and three of them
      // are not three failures.
      expect(await notices.list()).toEqual([]);
      const [job] = await scheduler.listJobs();
      expect(job).toMatchObject({ enabled: true, consecutiveFailures: 0 });
      expect(job!.recentOutcomes?.outcomes).toEqual([
        'skipped',
        'skipped',
        'skipped',
      ]);
      engine.complete();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(prompts()).toHaveLength(1);
      // The next one runs as always.
      const next = scheduler.runJob(JOB);
      await waitFor(prompts, (seen) => seen.length === 2, 'the next run');
      engine.complete();
      await expect(next).resolves.toMatchObject({ outcome: 'completed' });
    });

    test.runIf(engineName === 'acp')(
      'a failed automation in an existing shared chat keeps its detail on the authorized attention route',
      async () => {
        const notices = new NotificationService(
          bus,
          join(tmp, 'home'),
          999_999,
        );
        const deliveries: unknown[] = [];
        bus.subscribe((frame) => {
          if (frame.event === SERVER_EVENTS.NOTIFICATION_DELIVERED)
            deliveries.push(frame.data);
        });
        try {
          await startChat();
          await service.dispatch(
            {
              type: 'sendTurn',
              input: { threadId: THREAD, input: 'Shared report chat' },
            },
            { userId: OWNER },
          );
          await waitFor(
            prompts,
            (seen) => seen.length === 1,
            'the original chat',
          );
          engine.complete();
          await waitFor(
            methods,
            (seen) => seen.includes('turn.completed'),
            'the original turn completes',
          );
          const scheduler = startScheduler(notices);
          await addAutomation(scheduler);
          const run = scheduler.runJob(JOB);
          await waitFor(
            prompts,
            (seen) => seen.length === 2,
            'the automation turn',
          );
          if (!failAcpPrompt)
            throw new Error('The scripted ACP engine was required');
          failAcpPrompt('The report fixture did not respond.');
          await expect(run).resolves.toMatchObject({ outcome: 'failed' });

          const attention = createAttentionRoutes(
            new AttentionProjectionService(
              notices,
              service,
              { getRunConsole: async () => ({ gates: [] }) } as never,
              undefined,
              new FileConversationAcknowledgementStore(join(tmp, 'home')),
            ),
            {
              readAuthorityForRequest: (request) =>
                sessionReadAuthorityFromRequest(
                  request.headers.get('x-test-user') ?? '',
                  undefined,
                  undefined,
                ),
            },
          );
          const read = async (reader: string) =>
            (
              await json(
                await attention.request('/', {
                  headers: { 'x-test-user': reader },
                }),
              )
            ).data;
          const shared = await read(SHARED_READER);
          expect(shared.items).toContainEqual(
            expect.objectContaining({
              kind: 'session-failed',
              title: 'Shared report chat',
              body: 'The report fixture did not respond.',
            }),
          );
          // A failed chat needs whoever has it in their list, until they open it.
          expect(shared.needsYouCount).toBe(1);
          expect((await read('outside-reader')).items).toEqual([]);

          await scheduler.addJob({
            name: 'before-turn',
            schedule: { kind: 'every', everyMs: 60 * 60_000 },
            prompt: PROMPT,
            target: { kind: 'conversation', conversationId: THREAD },
            createdBy: { userId: 'outside-reader' },
          });
          await expect(scheduler.runJob('before-turn')).resolves.toMatchObject({
            outcome: 'failed',
            message: expect.stringContaining('not-invoked'),
          });
          expect(prompts()).toHaveLength(2);
          const routes = createNotificationRoutes(notices);
          const records = (await json(await routes.request('/?inbox=1'))).data;
          expect(records).toHaveLength(2);
          expect(deliveries).toHaveLength(2);
          for (const row of [...records, ...deliveries]) {
            expect(row).toMatchObject({
              title: 'An automation failed',
              body: 'Open Automations to see the work you can access.',
              metadata: { link: '/automations' },
            });
            expect(JSON.stringify(row)).not.toMatch(
              /report fixture did not respond|Shared report chat|repo-digest|before-turn/,
            );
          }
          const registry = parseHostedTenantRegistry({
            schemaVersion: 1,
            tenants: [{ id: 'fixture', authority: 'fixture.test' }],
          });
          const hosted = createNotificationRoutes(notices, {
            readAuthorityForRequest: () =>
              sessionReadAuthorityFromRequest(
                OWNER,
                { tenantId: tenantId('fixture') },
                registry,
              ),
            canReadSession: () => true,
          });
          expect((await json(await hosted.request('/'))).data).toEqual([]);
        } finally {
          await notices.shutdown();
        }
      },
    );

    test.runIf(engineName === 'acp')(
      'deleting the automation leaves its chat, the run it sent there and the reply untouched',
      async () => {
        await startChat();
        const scheduler = startScheduler();
        await addAutomation(scheduler);
        const run = scheduler.runJob(JOB);
        await waitFor(prompts, (seen) => seen.length === 1, 'the run');
        await (
          engine as unknown as { say: (text: string) => Promise<void> }
        ).say('The digest: two merged, one failing check.');
        engine.complete();
        await expect(run).resolves.toMatchObject({ outcome: 'completed' });
        // The chat's own record of the reply, before and after the delete.
        const replyText = () =>
          store
            .listEvents(THREAD)
            .map((row) => row.payload as { method?: string; delta?: string })
            .filter((event) => event.method === 'content.text-delta')
            .map((event) => event.delta)
            .join('');
        expect(replyText()).toContain('two merged, one failing check');
        const before = store.listEvents(THREAD).map((row) => row.sequence);
        expect(methods()).toEqual(
          expect.arrayContaining(['turn.started', 'turn.completed']),
        );

        await scheduler.removeJob(JOB);

        expect(await scheduler.listJobs()).toHaveLength(0);
        // Every event of the chat is still there, including the run's turn.
        expect(store.listEvents(THREAD).map((row) => row.sequence)).toEqual(
          before,
        );
        expect(methods()).toEqual(
          expect.arrayContaining(['turn.started', 'turn.completed']),
        );
        expect(store.conversationForSession(THREAD)).toBeDefined();
        // The message text is still readable from the chat.
        expect(replyText()).toContain(
          'The digest: two merged, one failing check.',
        );
      },
    );

    // The reported bug: a job an agent proposed from a non-Station-engine chat,
    // once approved, failed at run time with "Agent not found". The proposal
    // targets the proposing chat, so the approved job runs on its engine.
    // The approval is the real composition and scheduler create route; the
    // proposal row is written as the propose_job route writes it (its target
    // is asserted in agent-schedule-authority.routes.test.ts).
    test('an approved propose_job runs as a turn in the proposing chat, on its engine', async () => {
      await startChat();
      const scheduler = startScheduler();
      const agentSchedule = store.agentScheduleStore();
      const proposed = agentSchedule.insertJobProposal({
        conversationId: THREAD,
        sessionId: THREAD,
        job: {
          name: JOB,
          schedule: { kind: 'every', everyMs: 60 * 60_000 },
          prompt: PROMPT,
          agent: 'ops-bot',
          target: { kind: 'conversation', conversationId: THREAD },
        },
        now: Date.now(),
      });
      if (proposed.outcome !== 'proposed') throw new Error('not proposed');
      const composition = composeAgentSchedule({
        store: agentSchedule,
        threadInbox: undefined,
        scope: undefined,
        orchestration: {
          canUserReadConversation: () => true,
          ownerWritesInSomebodyElses: () => false,
          canUserEndSession: (_threadId, userId) => userId === OWNER,
          canUserMutateSession: (_threadId, userId) => userId === OWNER,
          currentConversationSessionId: (conversationId) => conversationId,
          readUsageLimitRecovery: async () => undefined,
        },
        hosted: false,
        isInternalRequest: () => false,
        isRequestPrincipalCurrent: () => true,
        requestUserId: () => OWNER,
        readAuthorityFor: () => ({ mode: 'personal' }) as never,
        tenantFor: () => undefined,
        dispatchActor: () => ({ userId: OWNER }),
        agentProject: async () => undefined,
        logger: { warn: vi.fn() },
      });
      const routes = createSchedulerRoutes(
        {
          createJob: (opts: Parameters<BuiltinScheduler['createJob']>[0]) =>
            scheduler.createJob(opts),
          listJobs: () => scheduler.listJobs(),
        } as never,
        { error: vi.fn(), info: vi.fn(), debug: vi.fn() } as never,
        {
          jobProposals: composition.jobProposals,
          admitAutomationTarget: composition.admitAutomationTarget,
          admitAutomationJob: composition.admitAutomationJob,
        },
      );
      const approved = await routes.request('/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...proposed.proposal.job,
          proposalId: proposed.proposal.id,
        }),
      });
      expect(approved.status).toBe(200);
      expect(agentSchedule.jobProposal(proposed.proposal.id)?.state).toBe(
        'approved',
      );

      const run = scheduler.runJob(JOB);
      await waitFor(prompts, (seen) => seen.length === 1, 'the approved run');
      expect(prompts()[0]).toContain(PROMPT);
      expect(stationTurns.invoke).not.toHaveBeenCalled();
      engine.complete();
      await expect(run).resolves.toMatchObject({ outcome: 'completed' });
    });

    test.runIf(engineName === 'codex')(
      'Pause leaves the active turn to Chat Stop and preserves its failure after restart',
      async () => {
        await startChat();
        const first = startScheduler();
        await addAutomation(first);
        const run = first.runJob(JOB);
        await waitFor(prompts, (seen) => seen.length === 1, 'the running turn');
        await first.disableJob(JOB);
        expect(engine.stopped()).toBe(false);
        expect(await first.getJobLogs(JOB)).toMatchObject([
          { state: 'running' },
        ]);
        await service.interruptTurn(THREAD);
        expect(engine.stopped()).toBe(true);
        engine.settleInterrupt();
        const receipt = await run;
        expect(receipt.outcome).toBe('failed');
        await first.stop();
        schedulers.splice(schedulers.indexOf(first), 1);
        const restarted = startScheduler();
        expect(await restarted.listJobs()).toMatchObject([{ enabled: false }]);
        const logs = await restarted.getJobLogs(JOB);
        expect(logs).toMatchObject([
          {
            state: 'failed',
            success: false,
            error: expect.stringMatching(/stopped|cancelled/),
          },
        ]);
        expect(receipt.runId).toBe(`schedule:built-in:${JOB}:${logs[0]!.id}`);
        expect(prompts()).toHaveLength(1);
      },
    );

    test('a restart between the hand-off and settling yields exactly one turn', async () => {
      await startChat();
      const first = startScheduler();
      await addAutomation(first);

      const interrupted = first.runJob(JOB);
      await waitFor(prompts, (seen) => seen.length === 1, 'the run');
      // The process stops while the run's turn is still open.
      await first.stop();
      schedulers.splice(schedulers.indexOf(first), 1);
      await expect(interrupted).resolves.toMatchObject({
        outcome: 'indeterminate',
      });
      engine.complete();
      await waitFor(
        methods,
        (seen) => seen.includes('turn.completed'),
        'the turn to end',
      );

      // A fresh scheduler over the same ledger: the dead run is never
      // replayed, and handing the same key over again is the same entry.
      const restarted = startScheduler();
      const logs = await restarted.getJobLogs(JOB);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ success: false, state: 'indeterminate' });
      const runId = logs[0]!.id.replace(/-1$/, '');
      const again = inbox.submit({
        conversationId: THREAD,
        clientTurnId: automationRunClientTurnId(runId),
        payload: {
          message: automationRunMessage({
            jobLabel: JOB_LABEL,
            prompt: PROMPT,
            lastSuccessAt: undefined,
          }),
          actor: { userId: OWNER },
        },
      });
      expect(again.outcome).toBe('queued');
      await inbox.idle();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(prompts()).toHaveLength(1);
      expect(
        store
          .listEvents(THREAD)
          .filter((row) => row.payload.method === 'turn.started'),
      ).toHaveLength(1);
    });
  },
);

test('a confirmed Stop settles only its scheduled turn without an engine abort', async () => {
  const root = makeTempDir('scheduled-turn-stop-');
  const store = new EventStore(join(root, 'events.sqlite'));
  try {
    const stop = {
      provider: 'station-agent',
      threadId: 'review-chat',
      method: 'session.stop-settled',
      outcome: 'cooperative',
      initiatedBy: 'user',
      byPerson: true,
      createdAt: '2026-10-28T00:01:00.000Z',
    } as const;
    store.appendEvent({ ...stop, eventId: 'other-stop', turnId: 'other' });
    const terminal = () =>
      readStoredScheduledTurnTerminal(store, 'review-chat', 'review-turn');
    expect(terminal()).toBeUndefined();
    store.appendEvent({ ...stop, eventId: 'stop', turnId: 'review-turn' });
    expect(terminal()).toEqual({
      kind: 'failed',
      reason: 'The run’s turn was stopped.',
    });
    await expect(runStoredTurn(store)).resolves.toMatchObject({
      kind: 'failed',
      error: 'The run’s turn was stopped.',
    });
  } finally {
    store.close();
  }
});

test('a turn whose ending could not be stored settles as unknown until a real terminal arrives', async () => {
  const root = makeTempDir('scheduled-turn-lost-');
  const store = new EventStore(join(root, 'events.sqlite'));
  try {
    const change = {
      provider: 'codex',
      threadId: 'review-chat',
      sessionId: 'review-chat',
      turnId: 'review-turn',
      method: 'session.state-changed',
      from: 'running',
      to: 'review_pending',
      createdAt: '2026-10-28T00:01:00.000Z',
    } as const;
    const terminal = () =>
      readStoredScheduledTurnTerminal(store, 'review-chat', 'review-turn');
    // Ordinary state changes fill the first page and decide nothing.
    for (let i = 0; i < SCHEDULED_TURN_TERMINAL_READ_LIMIT; i++)
      store.appendEvent({ ...change, eventId: `change-${i}` });
    expect(terminal()).toBeUndefined();
    store.appendEvent({
      ...change,
      eventId: 'turn-observation-lost:boundary',
      turnObservationLost: {
        boundaryId: 'boundary',
        providerTurnId: 'review-turn',
      },
    });
    // The receipt still counts when more state changes follow on a later page.
    for (let i = 0; i < SCHEDULED_TURN_TERMINAL_READ_LIMIT; i++)
      store.appendEvent({ ...change, eventId: `after-${i}` });
    expect(terminal()).toEqual({ kind: 'unknown' });
    await expect(runStoredTurn(store)).resolves.toEqual({
      kind: 'indeterminate',
      error:
        'Station could not record how the run’s turn ended; open the conversation to check.',
      conversationId: 'review-chat',
    });
    store.appendEvent({
      eventId: 'completed-after-loss',
      provider: 'codex',
      threadId: 'review-chat',
      turnId: 'review-turn',
      method: 'turn.completed',
      createdAt: '2026-10-28T00:02:00.000Z',
      finishReason: 'stop',
    } as never);
    expect(terminal()).toEqual({ kind: 'completed' });
  } finally {
    store.close();
  }
});

test('a run ends with its engine, also when neither the error nor the exit names the turn', async () => {
  const root = makeTempDir('scheduled-turn-engine-exit-');
  const store = new EventStore(join(root, 'events.sqlite'));
  try {
    const base = {
      provider: 'claude',
      threadId: 'review-chat',
      sessionId: 'review-chat',
      createdAt: '2026-12-25T06:19:17.000Z',
    } as const;
    const terminal = () =>
      readStoredScheduledTurnTerminal(store, 'review-chat', 'review-turn');
    // The engine of an earlier turn ended too, and says nothing about this one.
    store.appendEvent({
      ...base,
      eventId: 'earlier-exit',
      method: 'session.exited',
      exitCode: 0,
    } as never);
    store.appendEvent({
      ...base,
      eventId: 'started',
      turnId: 'review-turn',
      method: 'turn.started',
    } as never);
    expect(terminal()).toBeUndefined();
    store.appendEvent({
      ...base,
      eventId: 'broke',
      method: 'runtime.error',
      severity: 'error',
      message: 'The engine broke.',
    } as never);
    // It may still recover; only its exit decides.
    expect(terminal()).toBeUndefined();
    store.appendEvent({
      ...base,
      eventId: 'exited',
      method: 'session.exited',
      exitCode: 0,
    } as never);
    expect(terminal()).toEqual({
      kind: 'failed',
      reason: 'The engine reported an error: The engine broke.',
    });
    await expect(runStoredTurn(store)).resolves.toMatchObject({
      kind: 'failed',
      error: 'The engine reported an error: The engine broke.',
    });
  } finally {
    store.close();
  }
});

test('REVIEW: a completed turn after 50 deferred retry errors still settles', async () => {
  const root = makeTempDir('review-terminal-prefix-');
  const store = new EventStore(join(root, 'events.sqlite'));
  try {
    for (let i = 0; i < SCHEDULED_TURN_TERMINAL_READ_LIMIT + 1; i++)
      store.appendEvent({
        eventId: `retry-${i}`,
        provider: 'codex',
        threadId: 'review-chat',
        turnId: 'review-turn',
        method: 'runtime.error',
        createdAt: '2026-10-28T00:00:00.000Z',
        message: 'reconnecting',
        severity: 'error',
        retriable: true,
      });
    store.appendEvent({
      eventId: 'completed-after-retries',
      provider: 'codex',
      threadId: 'review-chat',
      turnId: 'review-turn',
      method: 'turn.completed',
      createdAt: '2026-10-28T00:01:00.000Z',
      finishReason: 'stop',
    } as never);
    expect(
      readScheduledTurnTerminal(
        store
          .listTurnEventsByMethods(
            'review-chat',
            'review-turn',
            SCHEDULED_TURN_TERMINAL_METHODS,
            SCHEDULED_TURN_TERMINAL_READ_LIMIT + 2,
          )
          .map((row) => row.payload),
      ),
    ).toEqual({ kind: 'completed' });
    const outcome = await runStoredTurn(store);
    expect(outcome).toMatchObject({ kind: 'completed' });
  } finally {
    store.close();
  }
});

function runStoredTurn(store: EventStore) {
  const runner = new ScheduledConversationRuns({
    submit: () => ({ outcome: 'queued', entry: { state: 'queued' } }) as never,
    entry: () =>
      ({
        state: 'sent',
        sessionId: 'review-chat',
        turnId: 'review-turn',
      }) as never,
    withdraw: () => false,
    personWait: (sessionId) => readStoredPersonWait(store, sessionId),
    waitsForPerson: () => false,
    turnTerminal: (sessionId, turnId) =>
      readStoredScheduledTurnTerminal(store, sessionId, turnId),
    startDedicated: async () => {
      throw new Error('not dedicated');
    },
    isIndeterminateStart: () => false,
    pollMs: 1,
    deadlineMs: 10,
  });
  return runner.run({
    jobId: 'review-job',
    jobName: 'review-job',
    jobLabel: 'Review job',
    runId: 'review-run',
    prompt: 'x',
    target: { kind: 'conversation', conversationId: 'review-chat' },
    createdBy: { userId: OWNER },
    lastSuccessAt: undefined,
    onConversationStarted: () => {},
    onHandedOff: () => {},
    signal: new AbortController().signal,
  });
}
