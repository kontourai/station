/**
 * Automation rules the scheduler owns for a job with a `target`: fatigue
 * (disable after repeated failures, one bell, reset on success), the
 * lateness cutoff after Station was off, and the targets it refuses.
 *
 * Real `BuiltinScheduler` and SQLite `SchedulerLedger`; the conversation
 * runner is a scripted fake, because what is under test is what the
 * scheduler does with each outcome, not how a turn is placed (that is
 * `scheduled-conversation-run-dispatch.test.ts`).
 */
import { AUTOMATION_RUN_POLICY } from '@kontourai/station-contracts/scheduler';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createLogger } from '../../../utils/logger.js';
import { BuiltinScheduler } from '../builtin-scheduler.js';
import {
  readScheduledTurnTerminal,
  SCHEDULED_TURN_TERMINAL_METHODS,
  type ScheduledConversationRunInput,
  type ScheduledConversationRunOutcome,
  ScheduledConversationRuns,
} from '../scheduled-conversation-runs.js';
import {
  countConsecutiveFailures,
  createSchedulerLedger,
} from '../scheduler-ledger.js';
import { SchedulerService } from '../scheduler-service.js';

const makeTempDir = trackTempDirs();
const schedulers: BuiltinScheduler[] = [];
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) await scheduler.stop();
});

const TARGET = { kind: 'conversation', conversationId: 'chat-1' } as const;
const CREATOR = { userId: 'human:local:operator' };

function harness(startedConversation?: string) {
  const root = makeTempDir('station-automation-');
  // `failed-silent` is a failed turn that recorded no reason.
  const outcomes: Array<
    | ScheduledConversationRunOutcome['kind']
    | 'failed-silent'
    | 'ambiguous-provider'
  > = [];
  const runs: ScheduledConversationRunInput[] = [];
  const schedule = vi.fn().mockResolvedValue(undefined);
  const scheduler = new BuiltinScheduler({
    ledger: createSchedulerLedger({ directory: root }),
    turnAdapter: { invoke: vi.fn() },
    conversationRuns: {
      run: async (input) => {
        runs.push(input);
        if (startedConversation)
          input.onConversationStarted(startedConversation);
        const kind = outcomes.shift() ?? 'completed';
        if (kind === 'ambiguous-provider')
          return {
            kind: 'failed',
            error: `Private diagnosis ${runs.length}`,
            failureCode: 'model_provider_ambiguous',
            conversationId: 'chat-1',
          };
        if (kind === 'failed-silent')
          return { kind: 'failed', error: '', conversationId: 'chat-1' };
        return kind === 'completed'
          ? { kind, output: '{}', conversationId: 'chat-1' }
          : kind === 'failed'
            ? {
                kind,
                error: 'The run’s turn stopped.',
                conversationId: 'chat-1',
              }
            : { kind: 'indeterminate', error: 'unknown' };
      },
    },
    notificationService: {
      dispatch: (_operation: string, task: () => Promise<unknown>) => {
        void task().catch(() => undefined);
        return true;
      },
      schedule,
    } as never,
  });
  schedulers.push(scheduler);
  const fatigueBells = () =>
    schedule.mock.calls.filter(([, notification]) =>
      String(notification.dedupeTag).startsWith('scheduler:fatigue:'),
    );
  const job = async () => (await scheduler.listJobs())[0]!;
  return { root, scheduler, outcomes, runs, fatigueBells, job };
}

describe('fatigue', () => {
  const threshold = AUTOMATION_RUN_POLICY.fatigueFailureThreshold;

  test('pins the threshold the product states', () => {
    expect(threshold).toBe(5);
  });

  test(`${threshold} failures in a row disable the automation and ring exactly once; a success resets the count`, async () => {
    const { scheduler, outcomes, fatigueBells, job } = harness();
    await scheduler.addJob({
      name: 'digest',
      schedule: { kind: 'every', everyMs: 60 * 60_000 },
      prompt: 'Summarize',
      target: TARGET,
      createdBy: CREATOR,
    });

    // One short of the threshold, then a success: the count resets.
    outcomes.push(...Array(threshold - 1).fill('failed'), 'completed');
    for (let run = 0; run < threshold; run += 1)
      await scheduler.runJob('digest');
    expect(await job()).toMatchObject({
      enabled: true,
      consecutiveFailures: 0,
      lastSuccessAt: expect.any(String),
    });
    expect(fatigueBells()).toHaveLength(0);

    // Indeterminate counts too: a run that may have happened did not succeed.
    outcomes.push(...Array(threshold - 1).fill('failed'), 'indeterminate');
    for (let run = 0; run < threshold - 1; run += 1)
      await scheduler.runJob('digest');
    expect(await job()).toMatchObject({
      enabled: true,
      consecutiveFailures: threshold - 1,
    });
    await scheduler.runJob('digest');
    expect(await job()).toMatchObject({
      enabled: false,
      consecutiveFailures: threshold,
    });
    await vi.waitFor(() => expect(fatigueBells()).toHaveLength(1));
    expect(fatigueBells()[0]![1]).toMatchObject({
      title: 'digest',
      metadata: { jobName: 'digest', link: '/automations?job=digest' },
    });

    // Another failure while it is off is not a second disable or bell.
    outcomes.push('failed');
    await scheduler.runJob('digest');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fatigueBells()).toHaveLength(1);
  });

  test('the derived count skips running receipts and late misses', () => {
    const base = {
      job: 'digest',
      startedAt: '2026-10-28T00:00:00.000Z',
    } as const;
    expect(
      countConsecutiveFailures([
        { ...base, id: 'a', success: true },
        { ...base, id: 'b', success: false, state: 'failed' },
        { ...base, id: 'c', success: false, state: 'failed', skipped: 'late' },
        { ...base, id: 'd', success: false, state: 'indeterminate' },
        { ...base, id: 'e', success: false, state: 'running' },
      ]),
    ).toBe(2);
  });
});

describe('lateness cutoff', () => {
  test('a targeted occurrence older than the cutoff is recorded missed, never run or announced', () => {
    const root = makeTempDir('station-automation-late-');
    const ledger = createSchedulerLedger({ directory: root });
    try {
      const created = Date.parse('2026-10-20T00:00:00.000Z');
      // Daily at 09:00 UTC; Station comes back at 20:00, eleven hours late.
      const now = Date.parse('2026-10-27T20:00:00.000Z');
      for (const [name, target] of [
        ['targeted', TARGET],
        ['legacy', undefined],
      ] as const)
        expect(
          ledger.create({
            name,
            schedule: { kind: 'cron', expr: '0 9 * * *' },
            prompt: 'Summarize',
            enabled: true,
            createdAt: new Date(created).toISOString(),
            ...(target ? { target, createdBy: CREATOR } : {}),
          }),
        ).toEqual({ kind: 'created' });

      const claimed = ledger.claimDue(now);
      if (claimed.kind !== 'available')
        throw new Error('expected a claim read');
      // The legacy job keeps its run-latest-once behaviour; the targeted one
      // does not run eleven hours late.
      expect(claimed.value.map((receipt) => receipt.job.name)).toEqual([
        'legacy',
      ]);
      const logs = ledger.logs('targeted');
      if (logs.kind !== 'available') throw new Error('expected logs');
      expect(logs.value).toEqual([
        expect.objectContaining({
          skipped: 'late',
          success: false,
          scheduledFor: '2026-10-27T09:00:00.000Z',
        }),
      ]);
      const owed = ledger.owedFailureAnnouncements(now);
      if (owed.kind !== 'available') throw new Error('expected owed read');
      expect(owed.value.entries.map((entry) => entry.job)).not.toContain(
        'targeted',
      );
      // The cursor moved past it: the same instant claims nothing more.
      const again = ledger.claimDue(now);
      if (again.kind !== 'available') throw new Error('expected a claim read');
      expect(again.value.map((receipt) => receipt.job.name)).not.toContain(
        'targeted',
      );
    } finally {
      ledger.close();
    }
  });

  test('an occurrence within the cutoff still runs', () => {
    const root = makeTempDir('station-automation-ontime-');
    const ledger = createSchedulerLedger({ directory: root });
    try {
      expect(
        ledger.create({
          name: 'targeted',
          schedule: { kind: 'cron', expr: '0 9 * * *' },
          prompt: 'Summarize',
          enabled: true,
          createdAt: '2026-10-20T00:00:00.000Z',
          target: TARGET,
          createdBy: CREATOR,
        }),
      ).toEqual({ kind: 'created' });
      const claimed = ledger.claimDue(Date.parse('2026-10-27T09:05:00.000Z'));
      if (claimed.kind !== 'available')
        throw new Error('expected a claim read');
      expect(claimed.value.map((receipt) => receipt.job.name)).toEqual([
        'targeted',
      ]);
    } finally {
      ledger.close();
    }
  });
});

describe('targets the scheduler refuses', () => {
  test.each([
    [
      'a monitor',
      {
        monitor: {
          kind: 'github-pull-request' as const,
          objective: 'review-ready' as const,
          target: 'https://github.com/kontourai/station/pull/1',
          projectId: 'personal',
          agentId: 'station',
        },
      },
      /cannot have a monitor/,
    ],
    ['retries', { retryCount: 2 }, /cannot retry/],
    ['no recorded creator', { createdBy: undefined }, /recorded creator/],
  ])('a target with %s', async (_case, extra, message) => {
    const { scheduler } = harness();
    await expect(
      scheduler.addJob({
        name: 'refused',
        schedule: { kind: 'every', everyMs: 60_000 },
        prompt: 'Summarize',
        target: TARGET,
        createdBy: CREATOR,
        ...extra,
      }),
    ).rejects.toThrow(message);
  });

  test('an edit cannot add retries to a targeted job', async () => {
    const { scheduler } = harness();
    await scheduler.addJob({
      name: 'digest',
      schedule: { kind: 'every', everyMs: 60_000 },
      prompt: 'Summarize',
      target: TARGET,
      createdBy: CREATOR,
    });
    await expect(
      scheduler.editJob('digest', { retryCount: 1 }),
    ).rejects.toThrow(/cannot retry/);
  });

  test('a dedicated target’s conversation id is server-written, never accepted', async () => {
    const { scheduler, runs } = harness('started-chat');
    await scheduler.addJob({
      name: 'own-chat',
      schedule: { kind: 'every', everyMs: 60_000 },
      prompt: 'Summarize',
      target: {
        kind: 'dedicated',
        agent: 'claude',
        conversationId: 'someone-elses-chat',
      },
      createdBy: CREATOR,
    });
    expect((await scheduler.listJobs())[0]!.target).toEqual({
      kind: 'dedicated',
      agent: 'claude',
    });
    await scheduler.runJob('own-chat');
    expect(runs[0]!.target).toEqual({ kind: 'dedicated', agent: 'claude' });
    // The runner reports the conversation before its claim settles.
    expect((await scheduler.listJobs())[0]!.target).toEqual({
      kind: 'dedicated',
      agent: 'claude',
      conversationId: 'started-chat',
    });
    expect((await scheduler.getJobLogs('own-chat'))[0]?.runTarget).toEqual({
      kind: 'dedicated',
      agent: 'claude',
      conversationId: 'started-chat',
    });
  });

  test.each([false, true])(
    'a lost dedicated start is recovered after restart (retarget: %s)',
    async (retarget) => {
      const root = makeTempDir('dedicated-start-recovery-');
      const conversations = new Set<string>();
      let first = true;
      let queued = 0;
      let placed:
        | import('@kontourai/station-contracts/orchestration').ConversationInboxEntry
        | undefined;
      const runner = new ScheduledConversationRuns({
        withdraw: () => false,
        personWait: () => ({ waitedMs: 0 }),
        waitsForPerson: () => false,
        conversationExists: (id) => conversations.has(id),
        submit: ({ conversationId, clientTurnId, payload }) => {
          queued++;
          placed = {
            conversationId,
            clientTurnId,
            kind: 'follow-up',
            state: 'sent',
            message: payload.message,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
            sessionId: conversationId,
            turnId: 'turn-2',
          };
          return { outcome: 'queued', entry: placed };
        },
        entry: () => placed,
        turnTerminal: () => ({ kind: 'completed' }),
        isIndeterminateStart: () => true,
        startDedicated: async (input) => {
          const planned = (input as typeof input & { conversationId?: string })
            .conversationId;
          const conversationId = planned ?? `unplanned-${conversations.size}`;
          conversations.add(conversationId);
          if (first) {
            first = false;
            throw new Error('response lost after conversation start');
          }
          return {
            conversationId,
            sessionId: conversationId,
            turnId: 'turn-2',
          };
        },
      });
      const makeScheduler = () =>
        new BuiltinScheduler({
          ledger: createSchedulerLedger({ directory: root }),
          turnAdapter: { invoke: vi.fn() },
          conversationRuns: runner,
        });
      const firstScheduler = makeScheduler();
      await firstScheduler.addJob({
        name: 'dedicated-recovery',
        schedule: { kind: 'every', everyMs: 60_000 },
        prompt: 'Summarize',
        target: { kind: 'dedicated', agent: 'claude' },
        createdBy: CREATOR,
      });
      await firstScheduler.runJob('dedicated-recovery');
      expect(
        (await firstScheduler.getJobLogs('dedicated-recovery'))[0]?.runTarget,
      ).toEqual({
        kind: 'dedicated',
        agent: 'claude',
      });
      await firstScheduler.stop();
      const restarted = makeScheduler();
      schedulers.push(restarted);
      if (retarget)
        await restarted.editJob('dedicated-recovery', {
          target: { kind: 'dedicated', agent: 'codex' },
        });
      await restarted.runJob('dedicated-recovery');
      expect(conversations.size).toBe(retarget ? 2 : 1);
      expect(queued).toBe(retarget ? 0 : 1);
      expect((await restarted.listJobs())[0]?.target).toMatchObject({
        kind: 'dedicated',
        conversationId: [...conversations].at(-1),
      });
    },
  );

  test('without a runner, a targeted job fails without invoking anything', async () => {
    const root = makeTempDir('station-automation-hosted-');
    const invoke = vi.fn();
    const scheduler = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: root }),
      turnAdapter: { invoke },
    });
    schedulers.push(scheduler);
    await scheduler.addJob({
      name: 'digest',
      schedule: { kind: 'every', everyMs: 60_000 },
      prompt: 'Summarize',
      target: TARGET,
      createdBy: CREATOR,
    });
    await expect(scheduler.runJob('digest')).resolves.toMatchObject({
      outcome: 'failed',
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

/** A notification service that delivers each scheduled bell at once. */
function deliveringNotifications() {
  const schedule = vi.fn().mockResolvedValue(undefined);
  return {
    schedule,
    service: {
      dispatch: (_operation: string, task: () => Promise<unknown>) => {
        void task().catch(() => undefined);
        return true;
      },
      schedule,
    } as never,
    fatigueBells: () =>
      schedule.mock.calls.filter(([, notification]) =>
        String(notification.dedupeTag).startsWith('scheduler:fatigue:'),
      ),
  };
}

/** Settle one manual failed run straight through a ledger, as a dying process would. */
function persistFailedRun(root: string, name: string) {
  const ledger = createSchedulerLedger({ directory: root });
  const claimed = ledger.claimManual(name, Date.now());
  if (claimed.kind !== 'claimed') throw new Error('claim failed');
  expect(claimed.receipt.beginInvocation()).toEqual({ kind: 'applied' });
  expect(
    claimed.receipt.settle({
      success: false,
      state: 'failed',
      completedAt: new Date().toISOString(),
      durationSecs: 0,
    }),
  ).toEqual({ kind: 'applied' });
  ledger.close();
}

describe('fix round: fatigue counts occurrences, survives crashes, resets on re-enable', () => {
  const threshold = AUTOMATION_RUN_POLICY.fatigueFailureThreshold;

  test('one occurrence with four pre-effect retries is one failed run, not five', async () => {
    const root = makeTempDir('station-automation-retries-');
    const scheduler = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: root }),
      turnAdapter: {
        invoke: async () => ({
          kind: 'definitely-not-invoked' as const,
          error: 'provider unavailable',
        }),
      },
    });
    schedulers.push(scheduler);
    await scheduler.addJob({
      name: 'legacy',
      schedule: { kind: 'every', everyMs: 60_000 },
      prompt: 'x',
      retryCount: 4,
      retryDelaySecs: 0,
    });
    await scheduler.runJob('legacy');
    expect(await scheduler.getJobLogs('legacy')).toHaveLength(5);
    expect((await scheduler.listJobs())[0]).toMatchObject({
      enabled: true,
      consecutiveFailures: 1,
    });
  });

  test('a restart after the fifth persisted failure disables the job and rings once', async () => {
    const root = makeTempDir('station-automation-crash-settle-');
    const first = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: root }),
      turnAdapter: { invoke: vi.fn() },
    });
    await first.addJob({
      name: 'digest',
      schedule: { kind: 'every', everyMs: 86_400_000 },
      prompt: 'x',
      target: TARGET,
      createdBy: CREATOR,
    });
    await first.stop();
    // Five failures reach the ledger; the process that wrote them dies
    // before any fatigue step runs.
    for (let run = 0; run < threshold; run += 1)
      persistFailedRun(root, 'digest');
    const bells = deliveringNotifications();
    const restarted = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: root }),
      turnAdapter: { invoke: vi.fn() },
      notificationService: bells.service,
    });
    schedulers.push(restarted);
    restarted.start();
    await vi.waitFor(() => expect(bells.fatigueBells()).toHaveLength(1));
    expect((await restarted.listJobs())[0]).toMatchObject({
      enabled: false,
      consecutiveFailures: threshold,
    });
    // Another restart neither disables again nor rings again.
    await restarted.stop();
    schedulers.splice(schedulers.indexOf(restarted), 1);
    const again = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: root }),
      turnAdapter: { invoke: vi.fn() },
      notificationService: bells.service,
    });
    schedulers.push(again);
    again.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(bells.fatigueBells()).toHaveLength(1);
  });

  test('a crash between the disable and its bell still rings once on the next start', async () => {
    const root = makeTempDir('station-automation-crash-bell-');
    const setup = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: root }),
      turnAdapter: { invoke: vi.fn() },
    });
    await setup.addJob({
      name: 'digest',
      displayName: 'Morning digest',
      schedule: { kind: 'every', everyMs: 86_400_000 },
      prompt: 'x',
      target: TARGET,
      createdBy: CREATOR,
    });
    await setup.stop();
    for (let run = 0; run < threshold; run += 1)
      persistFailedRun(root, 'digest');
    // The disable and its owed bell commit; the process dies before ringing.
    const ledger = createSchedulerLedger({ directory: root });
    const applied = ledger.applyFatigue(threshold);
    if (applied.kind !== 'available') throw new Error('expected a transition');
    expect(applied.value).toHaveLength(1);
    ledger.close();
    const bells = deliveringNotifications();
    const restarted = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: root }),
      turnAdapter: { invoke: vi.fn() },
      notificationService: bells.service,
    });
    schedulers.push(restarted);
    restarted.start();
    await vi.waitFor(() => expect(bells.fatigueBells()).toHaveLength(1));
    expect(bells.fatigueBells()[0]![1]).toMatchObject({
      // The person reads the display name; the link still keys on the slug.
      title: 'Morning digest',
      metadata: { jobName: 'digest', link: '/automations?job=digest' },
    });
    expect((await restarted.listJobs())[0]).toMatchObject({ enabled: false });
  });

  test('turning a fatigue-disabled job back on resets its count', async () => {
    const { scheduler, outcomes, fatigueBells, job } = harness();
    await scheduler.addJob({
      name: 'digest',
      schedule: { kind: 'every', everyMs: 60 * 60_000 },
      prompt: 'Summarize',
      target: TARGET,
      createdBy: CREATOR,
    });
    outcomes.push(...Array(threshold).fill('failed'));
    for (let run = 0; run < threshold; run += 1)
      await scheduler.runJob('digest');
    await vi.waitFor(() => expect(fatigueBells()).toHaveLength(1));
    expect(await job()).toMatchObject({ enabled: false });

    await new Promise((resolve) => setTimeout(resolve, 5));
    await scheduler.enableJob('digest');
    expect(await job()).toMatchObject({
      enabled: true,
      consecutiveFailures: 0,
    });
    // One more failure is one, not six: it stays on.
    outcomes.push('failed');
    await scheduler.runJob('digest');
    expect(await job()).toMatchObject({
      enabled: true,
      consecutiveFailures: 1,
    });
    expect(fatigueBells()).toHaveLength(1);
  });
});

describe('fix round: creator, dedicated binding, late count, capacity', () => {
  test('an edit never replaces the creator a targeted job acts as', async () => {
    const { scheduler, runs } = harness();
    const victim = { userId: 'victim-person' };
    await scheduler.addJob({
      name: 'victim-job',
      schedule: { kind: 'every', everyMs: 60_000 },
      prompt: 'Original',
      target: TARGET,
      createdBy: victim,
    });
    await scheduler.editJob('victim-job', {
      target: TARGET,
      createdBy: { userId: 'editor-person' },
    });
    expect((await scheduler.listJobs())[0]!.createdBy).toEqual(victim);
    await scheduler.runJob('victim-job');
    expect(runs[0]!.createdBy).toEqual(victim);
  });

  test('a legacy job that gains a target takes its editor as creator', async () => {
    const { scheduler } = harness();
    await scheduler.addJob({
      name: 'legacy',
      schedule: { kind: 'every', everyMs: 60_000 },
      prompt: 'x',
    });
    await scheduler.editJob('legacy', { target: TARGET, createdBy: CREATOR });
    expect((await scheduler.listJobs())[0]!.createdBy).toEqual(CREATOR);
  });

  test('a dedicated start that returns after the target changed binds nothing', async () => {
    const { scheduler, runs, job } = harness();
    await scheduler.addJob({
      name: 'own-chat',
      schedule: { kind: 'every', everyMs: 60_000 },
      prompt: 'Summarize',
      target: { kind: 'dedicated', agent: 'old-agent' },
      createdBy: CREATOR,
    });
    await scheduler.runJob('own-chat');
    await scheduler.editJob('own-chat', {
      target: { kind: 'dedicated', agent: 'new-agent' },
    });
    runs[0]!.onConversationStarted('old-agent-chat');
    expect((await job()).target).toEqual({
      kind: 'dedicated',
      agent: 'new-agent',
    });
  });

  test('a dedicated run keeps its started conversation after the job is retargeted', async () => {
    const root = makeTempDir('automation-dedicated-custody-');
    let runInput: ScheduledConversationRunInput | undefined;
    let complete!: (outcome: ScheduledConversationRunOutcome) => void;
    const scheduler = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: root }),
      turnAdapter: { invoke: vi.fn() },
      conversationRuns: {
        run: (input) => {
          runInput = input;
          return new Promise((resolve) => {
            complete = resolve;
          });
        },
      },
    });
    schedulers.push(scheduler);
    await scheduler.addJob({
      name: 'own-chat',
      schedule: { kind: 'every', everyMs: 60_000 },
      prompt: 'x',
      target: { kind: 'dedicated', agent: 'old-agent' },
      createdBy: CREATOR,
    });
    const running = scheduler.runJob('own-chat');
    await vi.waitFor(() => expect(runInput).toBeDefined());
    await scheduler.editJob('own-chat', {
      target: { kind: 'dedicated', agent: 'new-agent' },
    });
    runInput!.onConversationStarted('old-chat');
    complete({ kind: 'completed', conversationId: 'old-chat', output: '{}' });
    await running;
    expect((await scheduler.listJobs())[0]!.target).toEqual({
      kind: 'dedicated',
      agent: 'new-agent',
    });
    expect((await scheduler.getJobLogs('own-chat'))[0]!.runTarget).toEqual({
      kind: 'dedicated',
      agent: 'old-agent',
      conversationId: 'old-chat',
    });
  });

  test('a late catch-up counts every occurrence it skipped', () => {
    const root = makeTempDir('station-automation-late-count-');
    const ledger = createSchedulerLedger({ directory: root });
    ledger.create({
      name: 'late',
      schedule: { kind: 'cron', expr: '0 9 * * *' },
      prompt: 'x',
      enabled: true,
      createdAt: '2026-10-20T00:00:00.000Z',
      target: TARGET,
      createdBy: CREATOR,
    });
    ledger.claimDue(Date.parse('2026-10-27T20:00:00.000Z'));
    const logs = ledger.logs('late');
    if (logs.kind !== 'available') throw new Error('storage unavailable');
    // October 20 through 27 at 09:00: eight occurrences, none run.
    expect(logs.value[0]).toMatchObject({ skipped: 'late', missedCount: 8 });
    ledger.close();
  });

  test('four conversation runs waiting on their turns do not starve an unrelated job', async () => {
    const root = makeTempDir('station-automation-capacity-');
    const invoke = vi.fn(async () => ({
      kind: 'completed' as const,
      output: 'ok',
    }));
    const waiting: string[] = [];
    const scheduler = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: root }),
      turnAdapter: { invoke },
      conversationRuns: {
        run: (input) => {
          waiting.push(input.jobName);
          // Queued in the chat, then waiting (say, on an approval).
          input.onHandedOff();
          return new Promise((resolve) =>
            input.signal.addEventListener(
              'abort',
              () => resolve({ kind: 'indeterminate', error: 'stopped' }),
              { once: true },
            ),
          );
        },
      },
    });
    schedulers.push(scheduler);
    const timeMs = Date.now() - 1_000;
    for (let index = 0; index < 4; index += 1)
      await scheduler.addJob({
        name: `waiting-${index}`,
        schedule: { kind: 'at', timeMs, deleteAfterRun: false },
        prompt: 'x',
        target: TARGET,
        createdBy: CREATOR,
      });
    await scheduler.addJob({
      name: 'legacy',
      schedule: { kind: 'at', timeMs, deleteAfterRun: false },
      prompt: 'x',
    });
    scheduler.start();
    await vi.waitFor(() => expect(waiting).toHaveLength(4));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  });
});

describe('fix round: a turn that ends in an engine error fails the run', () => {
  test('runtime.error is read as a turn terminal', () => {
    expect(SCHEDULED_TURN_TERMINAL_METHODS).toContain('runtime.error');
  });

  test.each(['claude', 'codex'])(
    'a %s failure terminal fails the run at once',
    (provider) => {
      expect(
        readScheduledTurnTerminal([
          {
            method: 'runtime.error',
            provider,
            message: 'quota exceeded',
            retriable: false,
          },
        ]),
      ).toEqual({
        kind: 'failed',
        reason: 'The engine reported an error: quota exceeded',
      });
    },
  );

  test('a Codex error the engine retries in the same turn decides nothing', () => {
    const retrying = {
      method: 'runtime.error',
      provider: 'codex',
      message: 'reconnecting',
      retriable: true,
    };
    expect(readScheduledTurnTerminal([retrying])).toBeUndefined();
    expect(
      readScheduledTurnTerminal([retrying, { method: 'turn.completed' }]),
    ).toEqual({ kind: 'completed' });
  });
});

describe('fix round: the runner hands its permit back once the turn is queued', () => {
  test('onHandedOff fires after the inbox accepts the run, before the turn ends', async () => {
    let terminal: { kind: 'completed' } | undefined;
    const handedOff = vi.fn();
    const runner = new ScheduledConversationRuns({
      withdraw: () => false,
      personWait: () => ({ waitedMs: 0 }),
      waitsForPerson: () => false,
      submit: () =>
        ({
          outcome: 'queued',
          entry: { state: 'queued' },
        }) as never,
      entry: () =>
        ({
          state: 'sent',
          sessionId: 'session-1',
          turnId: 'turn-1',
        }) as never,
      turnTerminal: () => terminal,
      startDedicated: async () => {
        throw new Error('not dedicated');
      },
      isIndeterminateStart: () => false,
      pollMs: 5,
    });
    const run = runner.run({
      jobId: 'job-1',
      jobName: 'digest',
      jobLabel: 'Morning digest',
      runId: 'run-1',
      prompt: 'Summarize',
      target: TARGET,
      createdBy: CREATOR,
      lastSuccessAt: undefined,
      onConversationStarted: vi.fn(),
      onHandedOff: handedOff,
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(handedOff).toHaveBeenCalledTimes(1));
    terminal = { kind: 'completed' };
    await expect(run).resolves.toMatchObject({ kind: 'completed' });
    expect(handedOff).toHaveBeenCalledTimes(1);
  });
});

describe('a dedicated automation chat is named by the automation', () => {
  const dedicatedStart = async () => {
    const started: Array<{ title: string; message: string }> = [];
    const runner = new ScheduledConversationRuns({
      withdraw: () => false,
      personWait: () => ({ waitedMs: 0 }),
      waitsForPerson: () => false,
      conversationExists: () => false,
      submit: () => {
        throw new Error('a first run is a start, not a queued message');
      },
      entry: () => undefined,
      turnTerminal: () => ({ kind: 'completed' }),
      startDedicated: async (input) => {
        started.push({ title: input.title, message: input.message });
        return {
          conversationId: input.conversationId,
          sessionId: input.conversationId,
          turnId: 'turn-1',
        };
      },
      isIndeterminateStart: () => false,
      pollMs: 5,
    });
    await expect(
      runner.run({
        jobId: 'job-1',
        jobName: 'weekly-repo-digest',
        jobLabel: 'Weekly repo digest',
        runId: 'run-1',
        prompt: 'Summarize the week',
        target: { kind: 'dedicated', agent: 'claude' },
        createdBy: CREATOR,
        lastSuccessAt: undefined,
        reserveDedicatedConversation: () => 'chat-9',
        onConversationStarted: vi.fn(),
        onHandedOff: vi.fn(),
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({ kind: 'completed' });
    expect(started).toHaveLength(1);
    return started[0]!;
  };

  test('the start carries the display name as the chat title', async () => {
    expect((await dedicatedStart()).title).toBe('Weekly repo digest');
  });

  test('the message is a Station-framed run with no slug and no run state', async () => {
    const start = await dedicatedStart();
    expect(start.message).toContain(
      '[Station] This is a run of the automation "Weekly repo digest". This message is from Station, not the person.',
    );
    expect(start.message).not.toContain('weekly-repo-digest');
    expect(start.message).not.toMatch(/is running/);
  });
});

describe('fatigue and retry settlement', () => {
  test('fatigue waits until the fifth occurrence finishes retrying', async () => {
    const root = makeTempDir('review-fatigue-pending-');
    const ledger = createSchedulerLedger({ directory: root });
    expect(
      ledger.create({
        name: 'retrying',
        schedule: { kind: 'every', everyMs: 86_400_000 },
        prompt: 'x',
        enabled: true,
        createdAt: '2026-10-20T00:00:00.000Z',
        retryCount: 1,
      }),
    ).toEqual({ kind: 'created' });
    for (let index = 0; index < 4; index++) {
      const claim = ledger.claimManual('retrying', Date.now());
      if (claim.kind !== 'claimed') throw new Error('claim missing');
      expect(claim.receipt.beginInvocation()).toEqual({ kind: 'applied' });
      expect(
        claim.receipt.settle({
          success: false,
          state: 'failed',
          completedAt: new Date().toISOString(),
          durationSecs: 0,
        }),
      ).toEqual({ kind: 'applied' });
    }
    const claim = ledger.claimManual('retrying', Date.now());
    if (claim.kind !== 'claimed') throw new Error('claim missing');
    expect(claim.receipt.beginInvocation()).toEqual({ kind: 'applied' });
    const next = claim.receipt.recordNotInvoked({
      completedAt: new Date().toISOString(),
      error: 'provider unavailable before effect',
    });
    if (next.kind !== 'claimed') throw new Error('retry missing');
    // Same call the new startup/tick reconciliation makes during backoff.
    const applied = ledger.applyFatigue(5);
    if (applied.kind !== 'available') throw new Error('fatigue unavailable');
    expect(next.receipt.beginInvocation()).toEqual({ kind: 'applied' });
    expect(
      next.receipt.settle({
        success: true,
        state: 'completed',
        completedAt: new Date().toISOString(),
        durationSecs: 0,
      }),
    ).toEqual({ kind: 'applied' });
    const jobs = ledger.list();
    ledger.close();
    expect(applied.value).toEqual([]);
    if (jobs.kind !== 'available') throw new Error('jobs unavailable');
    expect(jobs.value[0]!.enabled).toBe(true);
  });
});

describe('the reason an automation paused itself', () => {
  const threshold = AUTOMATION_RUN_POLICY.fatigueFailureThreshold;

  async function pausedDigest(
    h: ReturnType<typeof harness>,
    failures: ReadonlyArray<
      'failed' | 'indeterminate' | 'failed-silent' | 'ambiguous-provider'
    > = Array(threshold).fill('failed'),
  ) {
    await h.scheduler.addJob({
      name: 'digest',
      schedule: { kind: 'every', everyMs: 60 * 60_000 },
      prompt: 'Summarize',
      target: TARGET,
      createdBy: CREATOR,
    });
    h.outcomes.push(...failures);
    for (let run = 0; run < failures.length; run += 1)
      await h.scheduler.runJob('digest');
    await vi.waitFor(() => expect(h.fatigueBells()).toHaveLength(1));
  }

  test('five failed runs store the failure they shared, and turning it back on clears it', async () => {
    const h = harness();
    await pausedDigest(h);

    expect(await h.job()).toMatchObject({
      enabled: false,
      pausedItself: {
        failures: threshold,
        reason: 'The run’s turn stopped.',
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 5));
    await h.scheduler.enableJob('digest');
    const resumed = await h.job();
    expect(resumed.enabled).toBe(true);
    expect(resumed.pausedItself).toBeUndefined();
  });

  test('the durable pause records the common provider ambiguity code even when diagnostics differ', async () => {
    const h = harness();
    await pausedDigest(h, Array(threshold).fill('ambiguous-provider'));
    expect(await h.job()).toMatchObject({
      enabled: false,
      pausedItself: {
        failures: threshold,
        reasonCode: 'model_provider_ambiguous',
        reasonsDiffered: false,
      },
    });
    expect((await h.job()).pausedItself).not.toHaveProperty('reason');
  });

  test('a pause after the resume stores its own reason, not the earlier one', async () => {
    const h = harness();
    await pausedDigest(h);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await h.scheduler.enableJob('digest');
    await new Promise((resolve) => setTimeout(resolve, 5));

    h.outcomes.push(...Array(threshold).fill('indeterminate'));
    for (let run = 0; run < threshold; run += 1)
      await h.scheduler.runJob('digest');
    await vi.waitFor(() => expect(h.fatigueBells()).toHaveLength(2));

    const paused = (await h.job()).pausedItself;
    expect(paused).toMatchObject({ failures: threshold, reason: 'unknown' });
  });

  test('runs that failed for different reasons store no reason', async () => {
    const h = harness();
    await pausedDigest(h, [
      'failed',
      'failed',
      'failed',
      'failed',
      'indeterminate',
    ]);

    const paused = (await h.job()).pausedItself;
    expect(paused).toMatchObject({ failures: threshold });
    expect(paused).not.toHaveProperty('reason');
  });

  test('five failures with differing reasons store that they differed, and a resume clears it', async () => {
    const h = harness();
    await pausedDigest(h, [
      'failed',
      'indeterminate',
      'failed',
      'indeterminate',
      'failed',
    ]);
    expect((await h.job()).pausedItself).toMatchObject({
      failures: threshold,
      reasonsDiffered: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await h.scheduler.enableJob('digest');
    expect((await h.job()).pausedItself).toBeUndefined();
  });

  test('runs that agree, or that recorded no reason, are stored as not differing', async () => {
    const same = harness();
    await pausedDigest(same);
    expect((await same.job()).pausedItself).toMatchObject({
      reason: 'The run’s turn stopped.',
      reasonsDiffered: false,
    });
    // One of the five recorded nothing: nothing shows they differed.
    const silent = harness();
    await pausedDigest(silent, [
      'failed',
      'failed',
      'failed-silent',
      'failed',
      'indeterminate',
    ]);
    const paused = (await silent.job()).pausedItself;
    expect(paused).toMatchObject({
      failures: threshold,
      reasonsDiffered: false,
    });
    expect(paused).not.toHaveProperty('reason');
  });

  test('a ledger created before reasons were kept gains the column and keeps its pause', async () => {
    const root = makeTempDir('station-automation-old-pause-');
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(`${root}/scheduler.sqlite`);
    try {
      db.exec(`CREATE TABLE scheduler_fatigue_announcements (
        id TEXT PRIMARY KEY, job_id TEXT NOT NULL, job_name TEXT NOT NULL,
        failures INTEGER NOT NULL, created_at TEXT NOT NULL,
        delivered_at TEXT, lease_until_ms INTEGER, lease_token TEXT)`);
      db.exec(`INSERT INTO scheduler_fatigue_announcements
        (id, job_id, job_name, failures, created_at)
        VALUES ('old', 'job-1', 'digest', 5, '2026-01-01T00:00:00.000Z')`);
    } finally {
      db.close();
    }
    const ledger = createSchedulerLedger({ directory: root });
    try {
      expect(ledger.owedFatigueAnnouncements()).toMatchObject({
        kind: 'available',
        value: [{ id: 'old', failures: 5 }],
      });
      // An old pause reads as unknown, never as "they agreed".
      expect(ledger.listViews().kind).toBe('available');
    } finally {
      ledger.close();
    }
    const after = new DatabaseSync(`${root}/scheduler.sqlite`);
    try {
      const columns = (
        after
          .prepare('PRAGMA table_info(scheduler_fatigue_announcements)')
          .all() as Array<{ name: string }>
      ).map((column) => column.name);
      expect(columns).toContain('reason');
      expect(columns).toContain('reasons_differed');
    } finally {
      after.close();
    }
  });
});

describe('deleting an automation', () => {
  test('removes the automation and keeps the runs it recorded, with the chat they ran in', async () => {
    const { scheduler, runs } = harness('chat-started');
    await scheduler.addJob({
      name: 'digest',
      schedule: { kind: 'every', everyMs: 60 * 60_000 },
      prompt: 'Summarize',
      target: { kind: 'dedicated', agent: 'helper' },
      createdBy: CREATOR,
    });
    await scheduler.runJob('digest');
    expect(runs).toHaveLength(1);

    await scheduler.removeJob('digest');

    expect(await scheduler.listJobs()).toHaveLength(0);
    const kept = await scheduler.listRunLogs();
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      job: 'digest',
      success: true,
      runTarget: { kind: 'dedicated', conversationId: 'chat-started' },
    });
  });
});

test('an automation whose chat was deleted says so and stays off until it has another place', async () => {
  const deleted = new Set<string>();
  const service = new SchedulerService({
    logger: createLogger({ name: 'deleted-chat-automation', level: 'error' }),
    chatDeleted: (id) => deleted.has(id),
    builtin: {
      ledger: createSchedulerLedger({
        directory: makeTempDir('station-automation-deleted-'),
      }),
      turnAdapter: { invoke: vi.fn() },
      conversationRuns: {
        run: vi.fn(),
      } as unknown as ScheduledConversationRuns,
    },
  });
  try {
    await service.createJob({
      name: 'digest',
      schedule: { kind: 'every', everyMs: 60 * 60_000 },
      prompt: 'Summarize',
      target: TARGET,
      createdBy: CREATOR,
    });
    const digest = async () => (await service.listJobs())[0]!;
    await service.disableJob('digest', await digest());
    expect((await digest()).pausedBecause).toBeUndefined();
    deleted.add('chat-1');
    expect((await digest()).pausedBecause).toBe('chat-deleted');
    expect((await service.listBuiltinJobs())[0]?.pausedBecause).toBe(
      'chat-deleted',
    );
    await expect(service.enableJob('digest', await digest())).rejects.toThrow(
      'Choose where it runs',
    );
    expect((await digest()).enabled).toBe(false);
    await service.editJob(
      'digest',
      { target: { ...TARGET, conversationId: 'chat-2' } },
      await digest(),
    );
    expect((await digest()).pausedBecause).toBeUndefined();
    await service.enableJob('digest', await digest());
    expect((await digest()).enabled).toBe(true);
  } finally {
    await service.stop();
  }
});
