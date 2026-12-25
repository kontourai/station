import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  SCHEDULER_EXECUTION_LIMITS,
  SCHEDULER_JOB_SLUG_ATTEMPTS,
} from '@kontourai/station-contracts/scheduler';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../__test-utils__/read-json.js';
import { createLogger } from '../../utils/logger.js';
import { SCHEDULER_LOG_BINDING_KEYS } from '../../utils/logger-correlation.js';
import { createServerLogReader } from '../infra/server-log-reader.js';
import {
  installServerLogSink,
  resetServerLogSinkForTests,
} from '../infra/server-log-store.js';

// ── Temp dir isolation — respect the shared test home override if present ──

const tempDir =
  process.env.STATION_HOME || join(tmpdir(), `scheduler-test-${process.pid}`);

// Mock chatFn for executeJob tests
let chatFnBehavior: { ok: boolean; text: string } = { ok: true, text: 'done' };
const mockChatFn = vi.fn(async () => {
  if (!chatFnBehavior.ok) throw new Error('Agent error');
  return chatFnBehavior.text;
});

// Must import AFTER mock so module-level constants use the mocked homedir
const { BuiltinScheduler, SchedulerJobConflictError } = await import(
  '../scheduling/builtin-scheduler.js'
);
const { ANNOUNCEMENT_LEASE_MS, createSchedulerLedger } = await import(
  '../scheduling/scheduler-ledger.js'
);
type BuiltinSchedulerOptions =
  import('../scheduling/builtin-scheduler.js').BuiltinSchedulerOptions;
const { SchedulerService } = await import('../scheduling/scheduler-service.js');
const {
  schedulerConcurrencyDeferrals,
  schedulerJobDuration,
  schedulerJobRuns,
} = await import('../../telemetry/metrics.js');
const { createSchedulerRoutes } = await import(
  '../../routes/operations/scheduler.js'
);

const mockLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn().mockReturnThis(),
  setLevel: vi.fn(),
  getLevel: vi.fn(() => 'info' as const),
};

function createBuiltin(
  options: { logger?: BuiltinSchedulerOptions['logger'] } = {},
) {
  return new BuiltinScheduler({
    ...options,
    turnAdapter: {
      invoke: async () => {
        try {
          return { kind: 'completed' as const, output: await mockChatFn() };
        } catch (error) {
          return {
            kind: 'indeterminate' as const,
            error: error instanceof Error ? error.message : 'failed',
          };
        }
      },
    },
  });
}

function createSchedulerService() {
  const scheduler = new SchedulerService({
    logger: mockLogger,
    builtin: {
      turnAdapter: {
        invoke: async () => {
          try {
            return { kind: 'completed' as const, output: await mockChatFn() };
          } catch (error) {
            return {
              kind: 'indeterminate' as const,
              error: error instanceof Error ? error.message : 'failed',
            };
          }
        },
      },
    },
  });
  scheduler.start();
  return scheduler;
}

beforeEach(() => {
  rmSync(join(tempDir, 'scheduler'), { recursive: true, force: true });
  mkdirSync(join(tempDir, 'scheduler', 'logs'), { recursive: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * A real ledger whose next `recordNotInvoked` answers are scripted, so the
 * retained-capability path (`unavailable` → later resolution) is reachable
 * without a storage fault. Everything else — including the resolving call —
 * is the real ledger's own behaviour.
 */
function ledgerWithScriptedNotInvoked(
  real: ReturnType<typeof createSchedulerLedger>,
  unavailableAnswers: number,
) {
  let remaining = unavailableAnswers;
  const wrap = (receipt: any) => ({
    ...receipt,
    recordNotInvoked: (input: { completedAt: string; error: string }) => {
      if (remaining > 0) {
        remaining -= 1;
        return { kind: 'unavailable' as const, reason: 'transient' as const };
      }
      return receipt.recordNotInvoked(input);
    },
  });
  return new Proxy(real, {
    get(target: any, prop: string | symbol) {
      if (prop === 'claimManual') {
        return (name: string, now: number) => {
          const outcome = target.claimManual(name, now);
          return outcome.kind === 'claimed'
            ? { kind: 'claimed', receipt: wrap(outcome.receipt) }
            : outcome;
        };
      }
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as ReturnType<typeof createSchedulerLedger>;
}

// ── Cron Engine ──

// nextCronTimes tests removed with cron.ts (archive#1940) — the cron engine
// is now @kontourai/ephemeris's schedule core, tested in
// src-server/services/scheduling/__tests__/builtin-scheduler-eval.test.ts.

// ── BuiltinScheduler CRUD ──

describe('BuiltinScheduler', () => {
  let scheduler: InstanceType<typeof BuiltinScheduler>;

  beforeEach(() => {
    scheduler = createBuiltin();
  });

  afterEach(() => {
    scheduler.stop();
  });

  test('addJob creates a job and listJobs returns it', async () => {
    await scheduler.addJob({
      name: 'test-job',
      prompt: 'do stuff',
      cron: '0 * * * *',
    });
    const jobs = await scheduler.listJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      name: 'test-job',
      prompt: 'do stuff',
      cron: '0 * * * *',
      enabled: true,
      provider: 'built-in',
      unattendedPrincipal: { kind: 'scheduled-job', jobId: expect.any(String) },
    });
  });

  test('addJob rejects duplicate names', async () => {
    await scheduler.addJob({ name: 'dup', prompt: 'a' });
    await expect(
      scheduler.addJob({ name: 'dup', prompt: 'b' }),
    ).rejects.toBeInstanceOf(SchedulerJobConflictError);
  });

  test('a create that repeats its request key answers the first job and stores no second', async () => {
    const requestKey = 'create-key-0001';
    const first = await scheduler.createJob({
      displayName: 'Audit recurring',
      prompt: 'a',
      requestKey,
      createdBy: { userId: 'person-1' },
    });
    // The first answer was lost to a timeout: the same submission goes again,
    // and the name would otherwise have been taken by a second slug.
    const again = await scheduler.createJob({
      displayName: 'Audit recurring',
      prompt: 'a',
      requestKey,
      createdBy: { userId: 'person-1' },
    });

    expect(first.replayed).toBeUndefined();
    expect(again).toEqual({
      output: first.output,
      name: first.name,
      replayed: true,
    });
    expect(await scheduler.listJobs()).toHaveLength(1);
  });

  test('a request key is never replayed across creators or without a key', async () => {
    const requestKey = 'create-key-0002';
    const mine = await scheduler.createJob({
      displayName: 'Same name',
      prompt: 'a',
      requestKey,
      createdBy: { userId: 'person-1' },
    });
    const theirs = await scheduler.createJob({
      displayName: 'Same name',
      prompt: 'a',
      requestKey,
      createdBy: { userId: 'person-2' },
    });
    const unkeyed = await scheduler.createJob({
      displayName: 'Same name',
      prompt: 'a',
      createdBy: { userId: 'person-1' },
    });

    expect(new Set([mine.name, theirs.name, unkeyed.name]).size).toBe(3);
    expect(theirs.replayed).toBeUndefined();
    expect(unkeyed.replayed).toBeUndefined();
    expect(await scheduler.listJobs()).toHaveLength(3);
  });

  test('a manual run whose turn ran and failed answers failed with its run', async () => {
    const failing = new BuiltinScheduler({
      ledger: createSchedulerLedger({
        directory: join(tempDir, 'manual-turn-failed'),
      }),
      turnAdapter: {
        invoke: vi
          .fn()
          .mockResolvedValue({ kind: 'failed', error: 'stream ended early' }),
      },
    });
    try {
      await failing.addJob({ name: 'ran-and-failed', prompt: 'run' });
      const receipt = await failing.runJob('ran-and-failed');
      expect(receipt).toMatchObject({
        outcome: 'failed',
        runId: expect.stringContaining('ran-and-failed'),
      });
      const logs = await failing.getJobLogs('ran-and-failed');
      expect(logs[0]).toMatchObject({ success: false, state: 'failed' });
    } finally {
      await failing.stop();
    }
  });

  test('replays a Starter manual operation without invoking the job twice', async () => {
    mockChatFn.mockClear();
    const first = scheduler.prepareStarterManualIntent('starter-operation-1');
    expect(first).toMatchObject({
      replayed: false,
      reference: {
        kind: 'receipt',
        owner: 'scheduler-run',
        id: expect.any(String),
      },
    });
    if (!first.activate) throw new Error('expected activation capability');
    const receipt = await first.activate();
    expect(receipt).toMatchObject({
      outcome: 'completed',
      runId: first.reference.id,
    });
    const replay = scheduler.prepareStarterManualIntent('starter-operation-1');
    expect(replay).toMatchObject({
      replayed: true,
      reference: first.reference,
      receipt,
    });
    expect(replay.activate).toBeUndefined();
    expect(mockChatFn).toHaveBeenCalledTimes(1);
  });

  test('executes an explicit Starter operation directly', async () => {
    const invoke = vi.fn().mockResolvedValue({
      kind: 'completed',
      output: 'ready',
    });
    const deferred = new BuiltinScheduler({
      ledger: createSchedulerLedger({
        directory: join(tempDir, 'starter-resource-deferral'),
      }),
      turnAdapter: { invoke },
    });
    try {
      const prepared = deferred.prepareStarterManualIntent(
        'starter-resource-operation',
      );
      if (!prepared.activate) throw new Error('expected activation capability');
      await expect(prepared.activate()).resolves.toMatchObject({
        outcome: 'completed',
        runId: prepared.reference.id,
      });
      expect(invoke).toHaveBeenCalledOnce();
      await expect(
        deferred.getJobLogs('station-starter-check'),
      ).resolves.toMatchObject([
        {
          id: expect.any(String),
          state: 'completed',
        },
      ]);
      expect(
        deferred.prepareStarterManualIntent('starter-resource-operation'),
      ).toMatchObject({
        replayed: true,
        completion: 'completed',
        reference: prepared.reference,
      });
    } finally {
      await deferred.stop();
    }
  });

  // #3563: the ledger skips an unreadable job record instead of failing the
  // tick; the scheduler is what has to say so, once.
  test('reports a quarantined job record once instead of failing the tick', async () => {
    const logger = { ...mockLogger, error: vi.fn(), warn: vi.fn() };
    const scheduler = createBuiltin({ logger });
    const database = new DatabaseSync(
      join(tempDir, 'scheduler', 'scheduler.sqlite'),
    );
    try {
      database
        .prepare(
          `INSERT INTO scheduler_jobs(name, job_id, revision, data, created_at, last_run_ms)
           VALUES ('damaged', 'damaged-job-id', 1, '{"name":', '2025-01-01T00:00:00.000Z', NULL)`,
        )
        .run();
    } finally {
      database.close();
    }
    try {
      scheduler.start();
      expect(logger.error).toHaveBeenCalledWith(
        'Scheduler job record is unreadable; it will not run until it is repaired or removed',
        {
          jobId: 'damaged-job-id',
          revision: 1,
        },
      );
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.warn).not.toHaveBeenCalledWith(
        'Scheduler storage unavailable during tick',
        expect.anything(),
      );
    } finally {
      await scheduler.stop();
    }
  });

  test('startup tick preserves a dead pre-invocation Starter claim for exact reclaim', async () => {
    const directory = join(tempDir, 'starter-restart-order');
    const invoke = vi.fn(async () => ({
      kind: 'completed' as const,
      output: 'ready',
    }));
    const abandoned = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory }),
      turnAdapter: { invoke },
    });
    const prepared = abandoned.prepareStarterManualIntent(
      'starter-restart-operation',
    );
    await abandoned.stop();

    const restarted = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory }),
      turnAdapter: { invoke },
    });
    try {
      restarted.start();
      const reclaimed = restarted.prepareStarterManualIntent(
        'starter-restart-operation',
      );
      expect(reclaimed).toMatchObject({
        replayed: true,
        reference: prepared.reference,
        activate: expect.any(Function),
      });
      await expect(reclaimed.activate?.()).resolves.toMatchObject({
        outcome: 'completed',
        runId: prepared.reference.id,
      });
      expect(invoke).toHaveBeenCalledTimes(1);
      const terminalReplay = restarted.prepareStarterManualIntent(
        'starter-restart-operation',
      );
      expect(terminalReplay).toMatchObject({
        replayed: true,
        completion: 'completed',
        reference: prepared.reference,
      });
      expect(terminalReplay.activate).toBeUndefined();
    } finally {
      await restarted.stop();
    }
  });

  /**
   * The retained not-invoked capability: `recordNotInvoked` answered
   * `unavailable`, so the execution path could not announce anything, and the
   * transition landed later inside the scheduler's own recovery loop. The
   * failed row is durable at that moment and nothing else will ever mention
   * it — these three tests pin that it is announced, and announced ONCE.
   */
  async function runWithScriptedNotInvoked(options: {
    name: string;
    directory: string;
    retryCount: number;
    unavailableAnswers: number;
    invoke: BuiltinSchedulerOptions['turnAdapter']['invoke'];
  }) {
    const real = createSchedulerLedger({
      directory: join(tempDir, options.directory),
    });
    const ledger =
      options.unavailableAnswers > 0
        ? ledgerWithScriptedNotInvoked(real, options.unavailableAnswers)
        : real;
    const schedule = vi.fn();
    const scheduler = new BuiltinScheduler({
      ledger,
      turnAdapter: { invoke: options.invoke },
      notificationService: {
        dispatch: (_name: string, effect: () => unknown) => effect(),
        schedule,
      } as never,
    });
    const events: Array<Record<string, unknown>> = [];
    scheduler.subscribe((data) => events.push(JSON.parse(data)));
    try {
      await scheduler.addJob({
        name: options.name,
        prompt: 'go',
        retryCount: options.retryCount,
      });
      const receipt = await scheduler.runJob(options.name);
      const failed = events.filter((e) => e.event === 'job.failed');
      return {
        receipt,
        failed,
        schedule,
        logs: await scheduler.getJobLogs(options.name),
      };
    } finally {
      await scheduler.stop();
    }
  }

  test('a retained not-invoked capability that resolves terminal is announced exactly once', async () => {
    const { receipt, failed, schedule, logs } = await runWithScriptedNotInvoked(
      {
        name: 'retained-terminal',
        directory: 'announce-retained-terminal',
        retryCount: 0,
        unavailableAnswers: 2,
        invoke: vi.fn().mockResolvedValue({
          kind: 'definitely-not-invoked' as const,
          error: 'adapter unavailable before invocation',
        }),
      },
    );

    expect(receipt.outcome).toBe('failed');
    const reason =
      'Engine never invoked: adapter unavailable before invocation';
    // The durable row and the announcement say the same thing.
    expect(logs).toMatchObject([{ success: false, error: reason }]);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      job: 'retained-terminal',
      error: reason,
    });
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(schedule).toHaveBeenCalledWith(
      'scheduler',
      expect.objectContaining({ body: reason }),
      { endsEarlierWithSame: 'jobName' },
    );
  });

  test('a retained not-invoked capability that resolves claimed announces its durable prior attempt once', async () => {
    const { failed, schedule, logs } = await runWithScriptedNotInvoked({
      name: 'retained-claimed',
      directory: 'announce-retained-claimed',
      retryCount: 1,
      unavailableAnswers: 2,
      invoke: vi
        .fn()
        .mockResolvedValueOnce({
          kind: 'definitely-not-invoked' as const,
          error: 'adapter unavailable before invocation',
        })
        .mockResolvedValueOnce({
          kind: 'completed' as const,
          output: 'retry ok',
        }),
    });

    const reason =
      'Engine never invoked: adapter unavailable before invocation';
    // Attempt 1 failed durably and attempt 2 succeeded: exactly one failure
    // row, exactly one announcement, and it names attempt 1's reason.
    expect(logs.filter((l) => !l.success)).toMatchObject([{ error: reason }]);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ job: 'retained-claimed', error: reason });
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  test('a not-invoked run whose transition lands immediately is announced once, not twice', async () => {
    // The immediate path already announces. The recovery path must not be
    // reached here at all, and if a future change routes both, the dedupe in
    // `announceSchedulerJobFailure` still has to hold.
    const { failed, schedule } = await runWithScriptedNotInvoked({
      name: 'immediate-terminal',
      directory: 'announce-immediate-terminal',
      retryCount: 0,
      unavailableAnswers: 0,
      invoke: vi.fn().mockResolvedValue({
        kind: 'definitely-not-invoked' as const,
        error: 'adapter unavailable before invocation',
      }),
    });

    expect(failed).toHaveLength(1);
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  test('a run abandoned by a dead owner reaches the user like any other failure', async () => {
    // Nothing is executing when reconciliation writes this run, so before the
    // ledger reported it the Failed row simply appeared with no broadcast and
    // nothing in the bell.
    const dead = createSchedulerLedger({
      directory: join(tempDir, 'scheduler'),
    });
    dead.create({
      name: 'abandoned',
      displayName: 'Abandoned check',
      prompt: 'run',
      enabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const claimed = dead.claimManual('abandoned', Date.now());
    if (claimed.kind !== 'claimed') throw new Error('expected a manual claim');
    expect(claimed.receipt.beginInvocation()).toEqual({ kind: 'applied' });
    dead.close();

    const schedule = vi.fn();
    const restarted = new BuiltinScheduler({
      turnAdapter: { invoke: vi.fn() },
      notificationService: {
        dispatch: (_name: string, effect: () => unknown) => effect(),
        schedule,
      } as never,
    });
    const events: Array<Record<string, unknown>> = [];
    restarted.subscribe((data) => events.push(JSON.parse(data)));
    restarted.start();
    restarted.stop();

    const failed = events.find((event) => event.event === 'job.failed');
    expect(failed).toMatchObject({
      job: 'abandoned',
      id: `${claimed.receipt.id}-1`,
      error:
        'Scheduler process stopped after this run was claimed; invocation was not replayed automatically.',
    });
    expect(schedule).toHaveBeenCalledWith(
      'scheduler',
      expect.objectContaining({
        category: 'job-failure',
        // Read when the recovered run is announced: the name people read.
        title: 'Abandoned check',
        body: 'Scheduler process stopped after this run was claimed; invocation was not replayed automatically.',
      }),
      { endsEarlierWithSame: 'jobName' },
    );
  });

  /**
   * The announcement outbox.
   *
   * A failed run becomes durable inside a transaction and is announced after
   * it commits. A process that dies in that window used to lose the
   * announcement entirely: the buffer carrying it was in memory, and the
   * in-process dedupe Set that a restart clears was the only thing that ever
   * asked "has this been announced?". The run's own row answers now.
   */
  function seedFailureNobodyWasToldAbout(directory: string): string {
    const dead = createSchedulerLedger({ directory });
    dead.create({
      name: 'crashed-before-announcing',
      prompt: 'run',
      enabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const claimed = dead.claimManual('crashed-before-announcing', Date.now());
    if (claimed.kind !== 'claimed') throw new Error('expected a manual claim');
    expect(claimed.receipt.beginInvocation()).toEqual({ kind: 'applied' });
    dead.close();

    // Reconciliation with no listener attached is exactly the durable state a
    // crash between COMMIT and the flush leaves behind: the Failed row
    // exists, and nothing anywhere announced it.
    const unflushed = createSchedulerLedger({ directory });
    expect(unflushed.claimDue(Date.now())).toMatchObject({
      kind: 'available',
      value: [],
    });
    unflushed.close();
    return `${claimed.receipt.id}-1`;
  }

  /**
   * A scheduler over `directory` whose notification service behaves like the
   * real one: `dispatch` ADMITS a task to an async queue and the write
   * happens inside it, so queue admission and persistence are separable —
   * which is the whole point of the two options here.
   *
   * `admit: false` is shutdown (nothing is ever queued). `stamp: false` is a
   * process that dies after the notification is durable but before the row
   * records it.
   */
  function schedulerOver(
    directory: string,
    options: { admit?: boolean; stamp?: boolean } = {},
  ) {
    const schedule = vi.fn(async () => ({}));
    const events: Array<Record<string, unknown>> = [];
    const real = createSchedulerLedger({ directory });
    const ledger = options.stamp === false ? ledgerThatNeverStamps(real) : real;
    const scheduler = new BuiltinScheduler({
      ledger,
      turnAdapter: { invoke: vi.fn() },
      notificationService: {
        dispatch: (_name: string, task: () => Promise<unknown>) => {
          if (options.admit === false) return false;
          void task().catch(() => undefined);
          return true;
        },
        schedule,
      } as never,
    });
    scheduler.subscribe((data) => events.push(JSON.parse(data)));
    return {
      scheduler,
      schedule,
      failures: () => events.filter((event) => event.event === 'job.failed'),
    };
  }

  /** Announces normally, then dies before the row can record it. */
  function ledgerThatNeverStamps(
    real: ReturnType<typeof createSchedulerLedger>,
  ) {
    return new Proxy(real, {
      get(target: any, prop: string | symbol) {
        if (prop === 'announcementOutbox') {
          return () => ({ ...target.announcementOutbox(), markAnnounced() {} });
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as ReturnType<typeof createSchedulerLedger>;
  }

  function owedIds(directory: string): string[] {
    const ledger = createSchedulerLedger({ directory });
    try {
      const outcome = ledger.owedFailureAnnouncements();
      if (outcome.kind !== 'available') throw new Error('unexpected outcome');
      return outcome.value.entries.map((entry) => entry.id);
    } finally {
      ledger.close();
    }
  }

  test('announces a failure the previous process recorded but died before reporting', async () => {
    const directory = join(tempDir, 'announcement-outbox-recovered');
    const runId = seedFailureNobodyWasToldAbout(directory);

    const booted = schedulerOver(directory);
    booted.scheduler.start();
    await booted.scheduler.stop();

    expect(booted.failures()).toHaveLength(1);
    expect(booted.failures()[0]).toMatchObject({
      job: 'crashed-before-announcing',
      id: runId,
      error:
        'Scheduler process stopped after this run was claimed; invocation was not replayed automatically.',
    });
    expect(booted.schedule).toHaveBeenCalledWith(
      'scheduler',
      expect.objectContaining({
        category: 'job-failure',
        title: 'crashed-before-announcing',
      }),
      { endsEarlierWithSame: 'jobName' },
    );
  });

  test('does not announce the same recovered failure again on the next start', async () => {
    const directory = join(tempDir, 'announcement-outbox-stamped');
    seedFailureNobodyWasToldAbout(directory);

    const booted = schedulerOver(directory);
    booted.scheduler.start();
    await booted.scheduler.stop();
    expect(booted.failures()).toHaveLength(1);

    // A restarted scheduler starts with an empty in-process dedupe Set, so
    // silence here can only come from the stamp the first boot wrote on the
    // run itself.
    const restarted = schedulerOver(directory);
    restarted.scheduler.start();
    await restarted.scheduler.stop();

    expect(restarted.failures()).toEqual([]);
    expect(restarted.schedule).not.toHaveBeenCalled();
  });

  test('a refused notification dispatch leaves the failure owed for the next start', async () => {
    // `dispatch` returns false while the notification service is shutting
    // down: nothing is queued and no bell entry will ever exist. Stamping on
    // admission alone would record a delivery that never happened — the same
    // silent loss, moved one layer down. The SSE broadcast is not a
    // substitute; it is ephemeral and may have no subscriber.
    const directory = join(tempDir, 'announcement-outbox-refused');
    const runId = seedFailureNobodyWasToldAbout(directory);

    const refused = schedulerOver(directory, { admit: false });
    refused.scheduler.start();
    await refused.scheduler.stop();
    expect(refused.schedule).not.toHaveBeenCalled();
    expect(owedIds(directory)).toEqual([runId]);

    const recovered = schedulerOver(directory);
    recovered.scheduler.start();
    await recovered.scheduler.stop();
    expect(recovered.schedule).toHaveBeenCalledTimes(1);
    expect(owedIds(directory)).toEqual([]);
  });

  test('recovers a failure left leased by a crashed process without waiting for another boot', async () => {
    // The ordinary crash-recovery path: a Station dies mid-announcement and
    // comes back seconds later, well inside its dead predecessor's 60s lease.
    // A boot-only sweep meets `leased-elsewhere`, returns, and never looks
    // again — the failure would then stay silent for the entire life of the
    // restarted process. The sweep arms one re-sweep for just after the lease
    // expires instead, so recovery needs no second restart.
    const directory = join(tempDir, 'announcement-outbox-crash-window');
    seedFailureNobodyWasToldAbout(directory);

    // Date plus the timer wheel: the re-sweep is armed against both.
    vi.useFakeTimers({
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    try {
      vi.setSystemTime(Date.parse('2026-03-01T00:00:00.000Z'));
      const crashed = schedulerOver(directory, { stamp: false });
      crashed.scheduler.start();
      await crashed.scheduler.stop();
      expect(crashed.schedule).toHaveBeenCalledTimes(1);
      // Durable state after the crash: announced to nobody's satisfaction —
      // the row is still owed, and still leased by the process that died.
      expect(owedIds(directory)).toHaveLength(1);

      const restarted = schedulerOver(directory);
      restarted.scheduler.start();
      expect(restarted.schedule).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_LEASE_MS + 600);
      expect(restarted.schedule).toHaveBeenCalledTimes(1);
      expect(restarted.failures()).toHaveLength(1);
      expect(owedIds(directory)).toEqual([]);

      // And exactly once: nothing re-arms after the row is stamped.
      await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_LEASE_MS * 3);
      expect(restarted.schedule).toHaveBeenCalledTimes(1);
      await restarted.scheduler.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  test('two schedulers over one home announce a recovered failure exactly once', async () => {
    // Ordinary concurrency: a desktop Station and a CLI over the same home
    // both sweep this table at boot. The lease, not the stamp, is what stops
    // the duplicate here — the second scheduler starts while the first one's
    // notification write is still in flight.
    const directory = join(tempDir, 'announcement-outbox-two-stations');
    seedFailureNobodyWasToldAbout(directory);

    const first = schedulerOver(directory);
    const second = schedulerOver(directory);
    first.scheduler.start();
    // Two PROCESSES: each scheduler owns its in-process dedupe Set, so the
    // second one cannot see the first's. It starts while the first one's
    // notification write is still in flight, so nothing is stamped yet and
    // only the lease can prevent the duplicate.
    second.scheduler.start();
    await first.scheduler.stop();
    await second.scheduler.stop();

    expect([...first.failures(), ...second.failures()]).toHaveLength(1);
    expect(
      first.schedule.mock.calls.length + second.schedule.mock.calls.length,
    ).toBe(1);
    expect(owedIds(directory)).toEqual([]);
  });

  test('executes a manual run directly', async () => {
    const ledger = createSchedulerLedger({
      directory: join(tempDir, 'manual-resource-posture'),
    });
    const invoke = vi.fn().mockResolvedValue({
      kind: 'completed',
      output: 'manual output',
    });
    const manualScheduler = new BuiltinScheduler({
      ledger,
      turnAdapter: { invoke },
    });
    try {
      await manualScheduler.addJob({ name: 'manual-posture', prompt: 'run' });

      await expect(manualScheduler.runJob('manual-posture')).resolves.toEqual(
        expect.objectContaining({ outcome: 'completed' }),
      );
      expect(invoke).toHaveBeenCalledOnce();
    } finally {
      await manualScheduler.stop();
    }
  });

  test('an explicit manual run proceeds at ceiling saturation', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let manualActiveInvocations = 0;
    const invoke = vi.fn(async ({ prompt }: { prompt: string }) => {
      if (prompt === 'run manual-bypass') {
        manualActiveInvocations = (bounded as any).activeInvocations.size;
        return { kind: 'completed' as const, output: 'manual completed' };
      }
      await gate;
      return { kind: 'completed' as const, output: 'done' };
    });
    const bounded = new BuiltinScheduler({
      ledger: createSchedulerLedger({
        directory: join(tempDir, 'scheduler-concurrency-limit'),
      }),
      turnAdapter: { invoke },
    });
    try {
      const names = Array.from(
        { length: SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs },
        (_, index) => `bounded-${index}`,
      );
      for (const name of names)
        await bounded.addJob({ name, prompt: `run ${name}` });
      const running = names
        .slice(0, SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs)
        .map((name) => bounded.runJob(name));
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenCalledTimes(
          SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs,
        ),
      );

      await bounded.addJob({
        name: 'manual-bypass',
        prompt: 'run manual-bypass',
      });
      await expect(bounded.runJob('manual-bypass')).resolves.toMatchObject({
        outcome: 'completed',
      });
      expect(invoke).toHaveBeenCalledTimes(
        SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs + 1,
      );
      expect(manualActiveInvocations).toBe(
        SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs + 1,
      );
      release();
      await expect(Promise.all(running)).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ outcome: 'completed' }),
        ]),
      );
    } finally {
      release?.();
      await bounded.stop();
    }
  });

  test('a deferred automatic occurrence is observable and reclaimed by a later tick', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const directory = join(tempDir, 'automatic-concurrency-reclaim');
    const ledger = createSchedulerLedger({ directory });
    const createdAt = new Date(Date.now() - 10_000).toISOString();
    const names = Array.from(
      { length: SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs + 1 },
      (_, index) => `automatic-${index}`,
    );
    for (const name of names) {
      ledger.create({
        name,
        prompt: name,
        schedule: { kind: 'every', everyMs: 1_000 },
        enabled: true,
        createdAt,
      });
    }
    const invoke = vi.fn(async ({ prompt }: { prompt: string }) => {
      if (prompt === names.at(-1)) {
        return { kind: 'completed' as const, output: 'reclaimed' };
      }
      await gate;
      return { kind: 'completed' as const, output: 'done' };
    });
    const logger = { ...mockLogger, warn: vi.fn(), child: vi.fn() } as any;
    logger.child.mockReturnValue(logger);
    const metric = vi
      .spyOn(schedulerConcurrencyDeferrals, 'add')
      .mockImplementation(() => undefined);
    const automatic = new BuiltinScheduler({
      ledger,
      logger,
      turnAdapter: { invoke },
    });
    const events: Array<Record<string, unknown>> = [];
    automatic.subscribe((data) => events.push(JSON.parse(data)));
    try {
      (automatic as any).tick();
      await vi.waitFor(() =>
        expect(
          events.filter((event) => event.event === 'job.deferred'),
        ).toHaveLength(1),
      );
      expect(events.find((event) => event.event === 'job.deferred')).toEqual({
        event: 'job.deferred',
        job: names.at(-1),
        provider: 'built-in',
        id: expect.stringMatching(/-1$/),
        reason: SCHEDULER_EXECUTION_LIMITS.concurrencyDeferralReason,
        disposition: 'released',
      });
      expect(logger.warn).toHaveBeenCalledWith(
        'Scheduler occurrence deferred by concurrency limit',
        expect.objectContaining({
          jobId: expect.any(String),
          targetKind: 'untargeted',
          errorClass: 'SchedulerCapacityDeferred',
        }),
      );
      expect(metric).toHaveBeenCalledWith(1, {
        reason: SCHEDULER_EXECUTION_LIMITS.concurrencyDeferralReason,
        disposition: 'released',
      });

      release();
      await vi.waitFor(() =>
        expect((automatic as any).runningJobs.size).toBe(0),
      );
      (automatic as any).tick();
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenCalledWith(
          expect.objectContaining({
            receipt: expect.objectContaining({
              job: expect.objectContaining({ name: names.at(-1) }),
            }),
          }),
        ),
      );
    } finally {
      release?.();
      await automatic.stop();
    }
  });

  test('retry backoff releases invocation capacity before the next attempt', async () => {
    const directory = join(tempDir, 'retry-capacity-release');
    const ledger = createSchedulerLedger({ directory });
    ledger.create({
      name: 'automatic-while-retries-wait',
      prompt: 'automatic',
      schedule: { kind: 'every', everyMs: 1_000 },
      enabled: true,
      createdAt: new Date(Date.now() - 10_000).toISOString(),
    });
    let peakActiveInvocations = 0;
    const invoke = vi.fn(async ({ prompt, receipt }: any) => {
      peakActiveInvocations = Math.max(
        peakActiveInvocations,
        (retrying as any).activeInvocations.size,
      );
      if (prompt === 'automatic') {
        return { kind: 'completed' as const, output: 'admitted' };
      }
      return receipt.attempt === 1
        ? {
            kind: 'definitely-not-invoked' as const,
            error: 'retry after backoff',
          }
        : { kind: 'completed' as const, output: 'retried' };
    });
    const retrying = new BuiltinScheduler({ ledger, turnAdapter: { invoke } });
    const runs: Promise<unknown>[] = [];
    try {
      for (
        let index = 0;
        index < SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs;
        index += 1
      ) {
        const name = `retry-wait-${index}`;
        await retrying.addJob({
          name,
          prompt: name,
          retryCount: 1,
          retryDelaySecs: 30,
        });
        runs.push(retrying.runJob(name));
      }
      await vi.waitFor(() =>
        expect(peakActiveInvocations).toBe(
          SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs,
        ),
      );
      await vi.waitFor(() =>
        expect((retrying as any).activeInvocations.size).toBe(0),
      );
      (retrying as any).tick();
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenCalledWith(
          expect.objectContaining({ prompt: 'automatic' }),
        ),
      );
    } finally {
      await retrying.stop();
      await Promise.all(runs);
    }
  });

  test('parked retries admit FIFO without a new arrival stealing free capacity', async () => {
    const ledger = createSchedulerLedger({
      directory: join(tempDir, 'retry-capacity-fifo'),
    });
    const waiterCount = 3;
    const createdAt = new Date(Date.now() - 10_000).toISOString();
    for (let index = 0; index < waiterCount; index += 1) {
      ledger.create({
        name: `parked-retry-${index}`,
        prompt: `parked-retry-${index}`,
        schedule: { kind: 'every', everyMs: 1_000 },
        enabled: true,
        retryCount: 1,
        createdAt,
      });
    }
    const claimed = ledger.claimDue(Date.now());
    if (claimed.kind !== 'available' || claimed.value.length !== waiterCount)
      throw new Error('expected one automatic receipt per parked retry');
    const retries = claimed.value.map((receipt) => {
      expect(receipt.beginInvocation()).toEqual({ kind: 'applied' });
      const advanced = receipt.recordNotInvoked({
        completedAt: new Date().toISOString(),
        error: 'retry safely',
      });
      if (advanced.kind !== 'claimed')
        throw new Error('expected an attempt-2 receipt');
      return advanced.receipt;
    });

    let finishInvocations!: () => void;
    const invocationGate = new Promise<void>((resolve) => {
      finishInvocations = resolve;
    });
    let peakActiveInvocations = 0;
    const admissionOrder: string[] = [];
    const invoke = vi.fn(async ({ prompt }: { prompt: string }) => {
      admissionOrder.push(prompt);
      peakActiveInvocations = Math.max(
        peakActiveInvocations,
        (bounded as any).activeInvocations.size,
      );
      await invocationGate;
      return { kind: 'completed' as const, output: 'retried' };
    });
    const bounded = new BuiltinScheduler({ ledger, turnAdapter: { invoke } });
    const releaseOccupied = Array.from(
      { length: SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs },
      (_, index) => (bounded as any).trackInvocation(`occupied-${index}`),
    );
    const executions = retries.map((receipt) =>
      (bounded as any).executeJob(receipt),
    );
    let lateWaiter!: Promise<(() => void) | undefined>;
    try {
      await vi.waitFor(() =>
        expect((bounded as any).invocationCapacityWaiters.size).toBe(
          waiterCount,
        ),
      );

      // Make one permit available without draining, then enqueue a later
      // arrival. The queued-first fence must admit the oldest waiter.
      (bounded as any).activeInvocations.delete('occupied-0');
      lateWaiter = (bounded as any).waitForInvocationCapacity('late');

      await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
      expect(admissionOrder).toEqual(['parked-retry-0']);
      expect(peakActiveInvocations).toBeLessThanOrEqual(
        SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs,
      );
      expect((bounded as any).activeInvocations.size).toBe(
        SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs,
      );
    } finally {
      for (const release of releaseOccupied) release();
      finishInvocations();
      await Promise.all(executions);
      const releaseLate = await lateWaiter;
      releaseLate?.();
      await bounded.stop();
    }
  });

  test('one drain admits exactly two FIFO waiters when two permits are free', async () => {
    const bounded = createBuiltin();
    const releases = Array.from(
      { length: SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs },
      (_, index) => (bounded as any).trackInvocation(`occupied-${index}`),
    );
    const waiters = ['first', 'second', 'third'].map((id) =>
      (bounded as any).waitForInvocationCapacity(id),
    );
    await vi.waitFor(() =>
      expect((bounded as any).invocationCapacityWaiters.size).toBe(3),
    );

    // Model two releases landing before the single drain turn.
    (bounded as any).activeInvocations.delete('occupied-0');
    (bounded as any).activeInvocations.delete('occupied-1');
    (bounded as any).drainInvocationCapacityWaiters();

    await vi.waitFor(() =>
      expect((bounded as any).invocationCapacityWaiters.size).toBe(1),
    );
    expect((bounded as any).activeInvocations.has('first')).toBe(true);
    expect((bounded as any).activeInvocations.has('second')).toBe(true);
    expect((bounded as any).activeInvocations.has('third')).toBe(false);

    for (const release of releases) release();
    for (const waiter of waiters) (await waiter)?.();
    await bounded.stop();
  });

  test('a parked retry wakes and completes when capacity is released', async () => {
    const ledger = createSchedulerLedger({
      directory: join(tempDir, 'retry-capacity-wake'),
    });
    ledger.create({
      name: 'parked-retry',
      prompt: 'parked-retry',
      schedule: { kind: 'every', everyMs: 1_000 },
      enabled: true,
      retryCount: 1,
      createdAt: new Date(Date.now() - 10_000).toISOString(),
    });
    const claimed = ledger.claimDue(Date.now());
    if (claimed.kind !== 'available' || !claimed.value[0])
      throw new Error('expected an automatic receipt');
    expect(claimed.value[0].beginInvocation()).toEqual({ kind: 'applied' });
    const advanced = claimed.value[0].recordNotInvoked({
      completedAt: new Date().toISOString(),
      error: 'retry safely',
    });
    if (advanced.kind !== 'claimed')
      throw new Error('expected an attempt-2 receipt');

    const invoke = vi
      .fn()
      .mockResolvedValue({ kind: 'completed', output: 'retried' });
    const logger = { ...mockLogger, warn: vi.fn(), info: vi.fn() } as any;
    logger.child.mockReturnValue(logger);
    const metric = vi
      .spyOn(schedulerConcurrencyDeferrals, 'add')
      .mockImplementation(() => undefined);
    const bounded = new BuiltinScheduler({
      ledger,
      logger,
      turnAdapter: { invoke },
    });
    const events: Array<Record<string, unknown>> = [];
    bounded.subscribe((data) => events.push(JSON.parse(data)));
    const releaseOccupied = Array.from(
      { length: SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs },
      (_, index) => (bounded as any).trackInvocation(`occupied-${index}`),
    );
    const execution = (bounded as any).executeJob(advanced.receipt);
    try {
      await vi.waitFor(() =>
        expect((bounded as any).invocationCapacityWaiters.size).toBe(1),
      );
      releaseOccupied.shift()?.();
      await expect(execution).resolves.toMatchObject({ outcome: 'completed' });
      expect(invoke).toHaveBeenCalledOnce();
      expect((bounded as any).invocationCapacityWaiters.size).toBe(0);
      expect(logger.warn).toHaveBeenCalledWith(
        'Scheduler retry waiting for invocation capacity',
        expect.objectContaining({
          runId: `${advanced.receipt.id}-2`,
          targetKind: 'untargeted',
        }),
      );
      expect(logger.info).toHaveBeenCalledWith(
        'Scheduler retry invocation capacity wait ended',
        expect.objectContaining({
          runId: `${advanced.receipt.id}-2`,
          targetKind: 'untargeted',
        }),
      );
      expect(metric).toHaveBeenCalledWith(1, {
        reason: SCHEDULER_EXECUTION_LIMITS.concurrencyDeferralReason,
        disposition: 'waiting',
      });
      expect(metric).toHaveBeenCalledWith(1, {
        reason: SCHEDULER_EXECUTION_LIMITS.concurrencyDeferralReason,
        disposition: 'admitted',
      });
      expect(events).toContainEqual({
        event: 'job.deferred',
        job: 'parked-retry',
        provider: 'built-in',
        id: `${advanced.receipt.id}-2`,
        reason: SCHEDULER_EXECUTION_LIMITS.concurrencyDeferralReason,
        disposition: 'waiting',
      });
    } finally {
      for (const release of releaseOccupied) release();
      await bounded.stop();
    }
  });

  test('shutdown drains a handed-off retry without stranding invocation capacity', async () => {
    const ledger = createSchedulerLedger({
      directory: join(tempDir, 'retry-capacity-shutdown'),
    });
    ledger.create({
      name: 'shutdown-retry',
      prompt: 'shutdown-retry',
      schedule: { kind: 'every', everyMs: 1_000 },
      enabled: true,
      retryCount: 1,
      createdAt: new Date(Date.now() - 10_000).toISOString(),
    });
    const claimed = ledger.claimDue(Date.now());
    if (claimed.kind !== 'available' || !claimed.value[0])
      throw new Error('expected an automatic receipt');
    expect(claimed.value[0].beginInvocation()).toEqual({ kind: 'applied' });
    const advanced = claimed.value[0].recordNotInvoked({
      completedAt: new Date().toISOString(),
      error: 'retry safely',
    });
    if (advanced.kind !== 'claimed')
      throw new Error('expected an attempt-2 receipt');

    const invoke = vi.fn();
    const metric = vi
      .spyOn(schedulerConcurrencyDeferrals, 'add')
      .mockImplementation(() => undefined);
    const bounded = new BuiltinScheduler({ ledger, turnAdapter: { invoke } });
    const releaseOccupied = Array.from(
      { length: SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs },
      (_, index) => (bounded as any).trackInvocation(`occupied-${index}`),
    );
    const execution = (bounded as any).executeJob(advanced.receipt);
    const queuedOnly = (bounded as any).waitForInvocationCapacity(
      'shutdown-queued',
    );
    await vi.waitFor(() =>
      expect((bounded as any).invocationCapacityWaiters.size).toBe(2),
    );

    releaseOccupied.shift()?.();
    await bounded.stop();

    await expect(execution).resolves.toMatchObject({
      outcome: 'indeterminate',
      error: 'Scheduler stopped before the next retry invocation',
    });
    expect(invoke).not.toHaveBeenCalled();
    await expect(queuedOnly).resolves.toBeUndefined();
    expect((bounded as any).invocationCapacityWaiters.size).toBe(0);
    expect(
      (bounded as any).activeInvocations.has(`${advanced.receipt.id}-2`),
    ).toBe(false);
    expect((bounded as any).activeInvocations.has('shutdown-queued')).toBe(
      false,
    );
    expect(metric).toHaveBeenCalledWith(1, {
      reason: SCHEDULER_EXECUTION_LIMITS.concurrencyDeferralReason,
      disposition: 'stopped',
    });
    for (const release of releaseOccupied) release();
  });

  test('a failed concurrency release reports indeterminate without broadcasting a deferral', async () => {
    const ledger = createSchedulerLedger({
      directory: join(tempDir, 'concurrency-release-indeterminate'),
    });
    ledger.create({
      name: 'release-indeterminate',
      prompt: 'run',
      schedule: { kind: 'every', everyMs: 1_000 },
      enabled: true,
      createdAt: new Date(Date.now() - 10_000).toISOString(),
    });
    const claimed = ledger.claimDue(Date.now());
    if (claimed.kind !== 'available' || !claimed.value[0]) {
      throw new Error('expected automatic claim');
    }
    const releaseDeferred = vi.fn(() => ({ kind: 'stale' as const }));
    const receipt = Object.freeze({
      ...claimed.value[0],
      releaseDeferred,
    });
    const logger = { ...mockLogger, warn: vi.fn() } as any;
    logger.child.mockReturnValue(logger);
    const metric = vi
      .spyOn(schedulerConcurrencyDeferrals, 'add')
      .mockImplementation(() => undefined);
    const bounded = new BuiltinScheduler({
      ledger,
      logger,
      turnAdapter: { invoke: vi.fn() },
    });
    const events: Array<Record<string, unknown>> = [];
    bounded.subscribe((data) => events.push(JSON.parse(data)));
    (bounded as any).activeInvocations = new Set(
      Array.from(
        { length: SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs },
        (_, index) => `occupied-${index}`,
      ),
    );
    try {
      await expect((bounded as any).executeJob(receipt)).resolves.toMatchObject(
        {
          outcome: 'indeterminate',
          error: 'Scheduler concurrency deferral receipt is stale',
        },
      );
      expect(releaseDeferred).toHaveBeenCalledOnce();
      expect(events).not.toContainEqual(
        expect.objectContaining({ event: 'job.deferred' }),
      );
      expect(logger.warn).toHaveBeenCalledWith(
        'Scheduler concurrency deferral receipt was indeterminate',
        expect.objectContaining({
          runId: expect.any(String),
          targetKind: 'untargeted',
          errorClass: 'SchedulerDeferralIndeterminate',
        }),
      );
      expect(metric).toHaveBeenCalledWith(1, {
        reason: SCHEDULER_EXECUTION_LIMITS.concurrencyDeferralReason,
        disposition: 'indeterminate',
      });
    } finally {
      (bounded as any).activeInvocations.clear();
      await bounded.stop();
    }
  });

  test('a provider deferral writes no run identity and a Starter deferral is failed', async () => {
    const deferred = createBuiltin();
    vi.spyOn(deferred as any, 'executeJob').mockResolvedValue({
      logId: 'never-written',
      outcome: 'deferred',
      success: false,
      error: 'provider retained no observable run',
      durationSecs: 0,
    });
    try {
      await expect(
        (deferred as any).executeManualClaim(
          'provider-job',
          { job: { name: 'provider-job' } },
          false,
        ),
      ).resolves.toEqual({
        outcome: 'deferred',
        message:
          "Job 'provider-job' deferred: provider retained no observable run",
      });
      await expect(
        (deferred as any).executeManualClaim(
          'station-starter-check',
          { job: { name: 'station-starter-check' } },
          true,
        ),
      ).resolves.toEqual({
        outcome: 'failed',
        message:
          "Job 'station-starter-check' deferred: provider retained no observable run",
      });
    } finally {
      await deferred.stop();
    }
  });

  test('an escaping monitor probe cleanup releases its invocation slot', async () => {
    const invoke = vi
      .fn()
      .mockResolvedValue({ kind: 'completed', output: 'after probe failure' });
    const escaping = new BuiltinScheduler({
      ledger: createSchedulerLedger({
        directory: join(tempDir, 'escaping-monitor-slot-release'),
      }),
      turnAdapter: { invoke },
      integrationSecretResolver: {
        resolveForIntegration: vi.fn().mockResolvedValue({
          environment: { GITHUB_TOKEN: 'test-token' },
          settlement: {
            settle: vi.fn(() => {
              throw new Error('monitor settlement exploded');
            }),
          },
        }),
      } as any,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('monitor transport exploded')),
    );
    try {
      await escaping.addJob({
        name: 'escaping-monitor',
        prompt: 'observe',
        schedule: { kind: 'every', everyMs: 60_000 },
        monitor: {
          kind: 'github-pull-request',
          objective: 'review-ready',
          target: 'https://github.com/kontourai/station/pull/971',
          projectId: 'personal',
          agentId: 'station',
          credentialSecretBinding: 'github-monitor',
        },
      });
      await escaping.addJob({ name: 'after-probe', prompt: 'continue' });
      await expect(escaping.runJob('escaping-monitor')).rejects.toThrow(
        'monitor settlement exploded',
      );
      expect((escaping as any).activeInvocations.size).toBe(0);
      await expect(escaping.runJob('after-probe')).resolves.toMatchObject({
        outcome: 'completed',
      });
      expect(invoke).toHaveBeenCalledOnce();
    } finally {
      await escaping.stop();
      vi.unstubAllGlobals();
    }
  });

  test('addJob validates name is required', async () => {
    await expect(scheduler.addJob({ name: '', prompt: 'x' })).rejects.toThrow(
      'Job name is required',
    );
  });

  test('addJob validates prompt is required', async () => {
    await expect(scheduler.addJob({ name: 'x', prompt: '' })).rejects.toThrow(
      'Job prompt is required',
    );
  });

  test('editJob updates allowed fields', async () => {
    await scheduler.addJob({
      name: 'edit-me',
      prompt: 'original',
      cron: '0 * * * *',
    });
    await scheduler.editJob('edit-me', {
      prompt: 'updated',
      cron: '*/5 * * * *',
    });
    const jobs = await scheduler.listJobs();
    expect(jobs[0]).toMatchObject({ prompt: 'updated', cron: '*/5 * * * *' });
  });

  test('editJob blocks protected fields', async () => {
    await scheduler.addJob({ name: 'protect-me', prompt: 'test' });
    const before = (await scheduler.listJobs())[0];
    await scheduler.editJob('protect-me', {
      name: 'hacked',
      createdAt: '1999-01-01',
    } as any);
    const after = (await scheduler.listJobs())[0];
    expect(after.name).toBe('protect-me');
    expect((after as any).createdAt).toBe((before as any).createdAt);
  });

  test('editJob throws for non-existent job', async () => {
    await expect(scheduler.editJob('ghost', { prompt: 'x' })).rejects.toThrow(
      "Job 'ghost' not found",
    );
  });

  test('removeJob deletes the job', async () => {
    await scheduler.addJob({ name: 'rm-me', prompt: 'bye' });
    await scheduler.removeJob('rm-me');
    expect(await scheduler.listJobs()).toHaveLength(0);
  });

  test('removeJob throws for non-existent job', async () => {
    await expect(scheduler.removeJob('nope')).rejects.toThrow(
      "Job 'nope' not found",
    );
  });

  test('enableJob / disableJob toggles enabled flag', async () => {
    await scheduler.addJob({
      name: 'toggle',
      prompt: 'test',
      cron: '0 * * * *',
    });
    await scheduler.disableJob('toggle');
    expect((await scheduler.listJobs())[0].enabled).toBe(false);
    await scheduler.enableJob('toggle');
    expect((await scheduler.listJobs())[0].enabled).toBe(true);
  });

  test('runJob throws for non-existent job', async () => {
    await expect(scheduler.runJob('missing')).rejects.toThrow(
      "Job 'missing' not found",
    );
  });

  test('getStats returns zero-based stats for jobs with no runs', async () => {
    await scheduler.addJob({ name: 'no-runs', prompt: 'test' });
    const stats = await scheduler.getStats();
    expect(stats.jobs[0]).toMatchObject({
      name: 'no-runs',
      total: 0,
      successes: 0,
      failures: 0,
      success_rate: 0,
    });
  });

  test('getStatus reflects running state', async () => {
    expect((await scheduler.getStatus()).running).toBe(false);
    scheduler.start();
    expect((await scheduler.getStatus()).running).toBe(true);
    scheduler.stop();
    expect((await scheduler.getStatus()).running).toBe(false);
  });

  test('getJobLogs returns empty for job with no runs', async () => {
    await scheduler.addJob({ name: 'no-logs', prompt: 'test' });
    expect(await scheduler.getJobLogs('no-logs')).toEqual([]);
  });

  test('subscribe / unsubscribe manages SSE clients', async () => {
    const messages: string[] = [];
    const unsub = scheduler.subscribe((d) => messages.push(d));

    // A manual run broadcasts on the same SSE fan-out, so a subscriber that
    // is really attached receives it.
    await scheduler.addJob({ name: 'sse-subscribed', prompt: 'test' });
    await scheduler.runJob('sse-subscribed');
    expect(messages.length).toBeGreaterThan(0);
    const deliveredWhileSubscribed = messages.length;

    // The half the old test never made: broadcast AFTER unsubscribing and
    // assert nothing more arrives. It only checked `typeof unsub`, which is
    // 'function' whether or not it removes the client.
    unsub();
    await scheduler.addJob({ name: 'sse-unsubscribed', prompt: 'test' });
    await scheduler.runJob('sse-unsubscribed');
    expect(messages).toHaveLength(deliveredWhileSubscribed);
  });

  test('listJobs includes nextRun for enabled cron jobs', async () => {
    const before = Date.now();
    await scheduler.addJob({
      name: 'cron-job',
      prompt: 'test',
      cron: '0 * * * *',
    });
    const jobs = await scheduler.listJobs();
    expect(jobs[0].nextRun).toBeDefined();
    // Parseable, and an actual future instant on the hour -- not merely a
    // string `new Date()` declines to throw on.
    const nextRun = Date.parse(jobs[0].nextRun!);
    expect(Number.isNaN(nextRun)).toBe(false);
    expect(nextRun).toBeGreaterThan(before);
    expect(new Date(nextRun).getUTCMinutes()).toBe(0);
  });

  test('listJobs omits nextRun for disabled jobs', async () => {
    await scheduler.addJob({
      name: 'disabled-job',
      prompt: 'test',
      cron: '0 * * * *',
    });
    await scheduler.disableJob('disabled-job');
    const jobs = await scheduler.listJobs();
    expect(jobs[0].nextRun).toBeUndefined();
  });

  test('runJob executes and creates log entry', async () => {
    chatFnBehavior = { ok: true, text: 'job output here' };
    await scheduler.addJob({ name: 'exec-job', prompt: 'do stuff' });
    const receipt = await scheduler.runJob('exec-job');
    await new Promise((r) => setTimeout(r, 50));
    const logs = await scheduler.getJobLogs('exec-job');
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(true);
    expect(logs[0].job).toBe('exec-job');
    expect(logs[0].durationSecs).toBeGreaterThanOrEqual(0);
    expect(receipt).toMatchObject({
      outcome: 'completed',
      runId: `schedule:built-in:exec-job:${logs[0]!.id}`,
    });
  });

  test('runJob records failure on agent error', async () => {
    chatFnBehavior = { ok: false, text: '' };
    await scheduler.addJob({ name: 'fail-job', prompt: 'break' });
    await scheduler.runJob('fail-job');
    await new Promise((r) => setTimeout(r, 50));
    const logs = await scheduler.getJobLogs('fail-job');
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
  });

  test('runJob writes output file readable through the provider file guard', async () => {
    chatFnBehavior = { ok: true, text: 'captured output' };
    await scheduler.addJob({ name: 'output-job', prompt: 'test' });
    await scheduler.runJob('output-job');
    await new Promise((r) => setTimeout(r, 50));
    const logs = await scheduler.getJobLogs('output-job');
    expect(logs[0].output).toBeTruthy();
    const output = await scheduler.readRunFile(logs[0].output!);
    expect(output).toBe('captured output');
  });

  test('runJob broadcasts started and completed events', async () => {
    chatFnBehavior = { ok: true, text: 'ok' };
    const events: any[] = [];
    scheduler.subscribe((d) => events.push(JSON.parse(d)));
    await scheduler.addJob({ name: 'event-job', prompt: 'test' });
    await scheduler.runJob('event-job');
    await new Promise((r) => setTimeout(r, 50));
    expect(
      events.some((e) => e.event === 'job.started' && e.job === 'event-job'),
    ).toBe(true);
    expect(
      events.some((e) => e.event === 'job.completed' && e.job === 'event-job'),
    ).toBe(true);
  });

  test('runJob broadcasts failed event on error', async () => {
    chatFnBehavior = { ok: false, text: '' };
    const events: any[] = [];
    scheduler.subscribe((d) => events.push(JSON.parse(d)));
    await scheduler.addJob({ name: 'fail-event-job', prompt: 'test' });
    await scheduler.runJob('fail-event-job');
    await new Promise((r) => setTimeout(r, 50));
    expect(
      events.some(
        (e) => e.event === 'job.failed' && e.job === 'fail-event-job',
      ),
    ).toBe(true);
  });

  test('start observers cannot block the durable invocation claim', async () => {
    const observerFault = createBuiltin({
      logger: {
        child: () => {
          throw new Error('logger observer unavailable');
        },
      } as any,
    });
    try {
      chatFnBehavior = { ok: true, text: 'still invoked' };
      await observerFault.addJob({ name: 'observer-start', prompt: 'go' });
      await expect(
        observerFault.runJob('observer-start'),
      ).resolves.toMatchObject({
        outcome: 'completed',
      });
      expect(
        (await observerFault.getJobLogs('observer-start'))[0],
      ).toMatchObject({
        success: true,
        state: 'completed',
      });
    } finally {
      await observerFault.stop();
    }
  });

  test('stop aborts a durable pre-effect retry delay before it authorizes another invocation', async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        kind: 'definitely-not-invoked' as const,
        error: 'agent unavailable before invocation',
      })
      .mockResolvedValueOnce({
        kind: 'completed' as const,
        output: 'retry ok',
      });
    const retrying = new BuiltinScheduler({
      turnAdapter: { invoke },
    });
    try {
      await retrying.addJob({
        name: 'stop-during-delay',
        prompt: 'go',
        retryCount: 1,
        // Comfortably larger than vi.waitFor's ~50ms poll interval. At 30ms
        // the test hinged on waitFor's immediate first check catching
        // invoke-1: one extra microtask hop on the attempt path (e.g. the
        // resource-posture admission await) pushed the call past that check,
        // the next poll landed after the delay had elapsed, and attempt 2
        // invoked before stop() ran. The property under test is stop-during-
        // delay ordering, which does not depend on the delay being 30ms.
        retryDelaySecs: 0.25,
      });
      const running = retrying.runJob('stop-during-delay');
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
      const stopping = retrying.stop();
      const [receipt] = await Promise.all([running, stopping]);
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(receipt).toMatchObject({
        outcome: 'indeterminate',
        runId: expect.stringMatching(/-2$/),
      });
      if (!receipt.runId) throw new Error('expected observable retry receipt');
    } finally {
      await retrying.stop();
    }
  });

  test('a retried manual receipt points at its final attempt log', async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        kind: 'definitely-not-invoked' as const,
        error: 'agent unavailable before invocation',
      })
      .mockResolvedValueOnce({
        kind: 'completed' as const,
        output: 'retry ok',
      });
    const retrying = new BuiltinScheduler({ turnAdapter: { invoke } });
    try {
      await retrying.addJob({
        name: 'retry-run-correlation',
        prompt: 'go',
        retryCount: 1,
      });
      const receipt = await retrying.runJob('retry-run-correlation');
      const logs = await retrying.getJobLogs('retry-run-correlation');
      const final = logs.at(-1)!;
      expect(receipt).toMatchObject({
        outcome: 'completed',
        runId: `schedule:built-in:retry-run-correlation:${final.id}`,
      });
      expect(final.attempt).toBe(2);
    } finally {
      await retrying.stop();
    }
  });

  test('retries an exact advanced receipt after transient not-invoked readback ambiguity without leaving the job busy', async () => {
    let throwAfterCommit = true;
    let throwReadback = true;
    const ledger = createSchedulerLedger({
      directory: join(tempDir, 'retry-not-invoked-readback'),
      afterNotInvokedCommit: () => {
        if (throwAfterCommit) {
          throwAfterCommit = false;
          throw new Error('native post-commit ambiguity');
        }
      },
      beforeNotInvokedReadback: () => {
        if (throwReadback) {
          throwReadback = false;
          throw new Error('transient readback unavailable');
        }
      },
    });
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        kind: 'definitely-not-invoked' as const,
        error: 'adapter unavailable before invocation',
      })
      .mockResolvedValueOnce({ kind: 'completed' as const, output: 'retry ok' })
      .mockResolvedValueOnce({
        kind: 'completed' as const,
        output: 'next manual run ok',
      });
    const retrying = new BuiltinScheduler({ ledger, turnAdapter: { invoke } });
    try {
      await retrying.addJob({
        name: 'retry-not-invoked-readback',
        prompt: 'go',
        retryCount: 1,
      });

      await expect(
        retrying.runJob('retry-not-invoked-readback'),
      ).resolves.toMatchObject({ outcome: 'completed' });
      expect(invoke).toHaveBeenCalledTimes(2);
      await expect(
        retrying.runJob('retry-not-invoked-readback'),
      ).resolves.toMatchObject({ outcome: 'completed' });
      expect(invoke).toHaveBeenCalledTimes(3);
    } finally {
      await retrying.stop();
    }
  });

  test('retains a definitely-not-invoked capability through repeated real SQLite lock failures without reinvoking attempt one', async () => {
    const directory = join(tempDir, 'retry-not-invoked-sqlite-lock');
    let unavailableTransitions = 0;
    const ledger = createSchedulerLedger({
      directory,
      busyTimeoutMs: 10,
      onNotInvokedUnavailable: () => {
        unavailableTransitions += 1;
      },
    });
    let child: ReturnType<typeof spawn> | undefined;
    let childExited = false;
    let childExit: Promise<unknown> | undefined;
    const lockProgram = `
      import { DatabaseSync } from 'node:sqlite';
      const database = new DatabaseSync(process.argv[1]);
      database.exec('BEGIN IMMEDIATE');
      console.log('locked');
      setTimeout(() => {
        database.exec('COMMIT');
        database.close();
        console.log('released');
        process.exit(0);
      }, 160);
    `;
    const invoke = vi.fn(async () => {
      if (child) return { kind: 'completed' as const, output: 'retry ok' };
      child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          lockProgram,
          join(directory, 'scheduler.sqlite'),
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
      );
      childExit = once(child, 'exit');
      const [locked] = (await once(child.stdout!, 'data')) as [Buffer];
      expect(locked.toString()).toContain('locked');
      return {
        kind: 'definitely-not-invoked' as const,
        error: 'adapter unavailable before invocation',
      };
    });
    const retrying = new BuiltinScheduler({ ledger, turnAdapter: { invoke } });
    try {
      await retrying.addJob({
        name: 'retry-not-invoked-sqlite-lock',
        prompt: 'go',
        retryCount: 1,
        // The durable transition may recover only after the writer releases
        // its lock. That recovered attempt must still honour the job backoff
        // before it can invoke the adapter.
        retryDelaySecs: 0.25,
      });
      const running = retrying.runJob('retry-not-invoked-sqlite-lock');
      await vi.waitFor(() => expect(childExit).toBeDefined());
      await childExit!;
      childExited = true;
      await new Promise((resolve) => setTimeout(resolve, 75));
      expect(invoke).toHaveBeenCalledOnce();

      const result = await running;
      expect(result).toMatchObject({ outcome: 'completed' });
      expect(invoke).toHaveBeenCalledTimes(2);
      expect(unavailableTransitions).toBeGreaterThan(2);
      const logs = await retrying.getJobLogs('retry-not-invoked-sqlite-lock');
      expect(logs.map((log) => log.attempt)).toEqual([1, 2]);
    } finally {
      await retrying.stop();
      if (!childExited && child?.exitCode === null) {
        child.kill('SIGKILL');
        await once(child, 'exit');
      }
    }
  });

  test('applies configured backoff after exact transition recovery and preserves the advanced retry when stopped', async () => {
    const directory = join(tempDir, 'recovered-not-invoked-backoff');
    let throwAfterCommit = true;
    let throwReadback = true;
    let unavailableTransitions = 0;
    const ledger = createSchedulerLedger({
      directory,
      afterNotInvokedCommit: () => {
        if (throwAfterCommit) {
          throwAfterCommit = false;
          throw new Error('post-commit ambiguity');
        }
      },
      beforeNotInvokedReadback: () => {
        if (throwReadback) {
          throwReadback = false;
          throw new Error('first readback unavailable');
        }
      },
      onNotInvokedUnavailable: () => {
        unavailableTransitions += 1;
      },
    });
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        kind: 'definitely-not-invoked' as const,
        error: 'adapter unavailable before invocation',
      })
      .mockResolvedValueOnce({ kind: 'completed' as const, output: 'late' });
    const scheduler = new BuiltinScheduler({ ledger, turnAdapter: { invoke } });
    let replacement: ReturnType<typeof createSchedulerLedger> | undefined;
    try {
      await scheduler.addJob({
        name: 'recovered-not-invoked-backoff',
        prompt: 'go',
        retryCount: 1,
        retryDelaySecs: 0.5,
      });
      const running = scheduler.runJob('recovered-not-invoked-backoff');
      await vi.waitFor(() => expect(unavailableTransitions).toBeGreaterThan(0));
      // The same handle recovers attempt two after the short ambiguity retry,
      // but that recovery must not invoke it before its configured backoff.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(invoke).toHaveBeenCalledOnce();

      const [receipt] = await Promise.all([running, scheduler.stop()]);
      expect(receipt).toMatchObject({
        outcome: 'indeterminate',
        runId: expect.stringMatching(/-2$/),
      });
      if (!receipt.runId) throw new Error('expected observable retry receipt');
      expect(invoke).toHaveBeenCalledOnce();

      replacement = createSchedulerLedger({ directory });
      const resumed = replacement.claimManual(
        'recovered-not-invoked-backoff',
        Date.now(),
      );
      expect(resumed).toMatchObject({
        kind: 'claimed',
        receipt: {
          attempt: 2,
          id: receipt.runId
            .replace('schedule:built-in:recovered-not-invoked-backoff:', '')
            .replace(/-2$/, ''),
        },
      });
    } finally {
      replacement?.close();
      await scheduler.stop();
    }
  });

  test('stop aborts a retained unavailable transition without a detached retry and restart reconciles it conservatively', async () => {
    const directory = join(tempDir, 'stop-retained-not-invoked');
    let markStalled: (() => void) | undefined;
    const stalled = new Promise<void>((resolve) => {
      markStalled = resolve;
    });
    let unavailableTransitions = 0;
    const ledger = createSchedulerLedger({
      directory,
      busyTimeoutMs: 10,
      onNotInvokedUnavailable: () => {
        unavailableTransitions += 1;
        if (unavailableTransitions >= 3) markStalled?.();
      },
    });
    let child: ReturnType<typeof spawn> | undefined;
    let childExited = false;
    const invoke = vi.fn(async () => {
      child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `
            import { DatabaseSync } from 'node:sqlite';
            const database = new DatabaseSync(process.argv[1]);
            database.exec('BEGIN IMMEDIATE');
            console.log('locked');
            setInterval(() => undefined, 1000);
          `,
          join(directory, 'scheduler.sqlite'),
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
      );
      await once(child.stdout!, 'data');
      return {
        kind: 'definitely-not-invoked' as const,
        error: 'adapter unavailable before invocation',
      };
    });
    const scheduler = new BuiltinScheduler({ ledger, turnAdapter: { invoke } });
    let replacement: ReturnType<typeof createSchedulerLedger> | undefined;
    try {
      await scheduler.addJob({
        name: 'stop-retained-not-invoked',
        prompt: 'go',
        retryCount: 1,
      });
      const run = scheduler.runJob('stop-retained-not-invoked');
      await stalled;

      const [receipt] = await Promise.all([run, scheduler.stop()]);
      expect(receipt).toMatchObject({ outcome: 'indeterminate' });
      expect(invoke).toHaveBeenCalledOnce();

      child!.kill('SIGKILL');
      await once(child!, 'exit');
      childExited = true;
      replacement = createSchedulerLedger({ directory });
      expect(
        replacement.claimManual('stop-retained-not-invoked', Date.now()),
      ).toEqual(expect.objectContaining({ kind: 'claimed' }));
      expect(replacement.allLogs()).toEqual({
        kind: 'available',
        value: expect.arrayContaining([
          expect.objectContaining({ state: 'indeterminate', attempt: 1 }),
        ]),
      });
    } finally {
      replacement?.close();
      await scheduler.stop();
      if (!childExited && child?.exitCode === null) {
        child.kill('SIGKILL');
        await once(child, 'exit');
      }
    }
  });

  test('stop closes its ledger exactly once so a same-process replacement can claim safely', async () => {
    const directory = mkdtempSync(
      join(tmpdir(), 'scheduler-stop-replacement-'),
    );
    const ledger = createSchedulerLedger({ directory });
    const close = vi.spyOn(ledger, 'close');
    const owned = new BuiltinScheduler({
      ledger,
      turnAdapter: {
        invoke: vi.fn().mockResolvedValue({ kind: 'completed', output: 'ok' }),
      },
    });
    try {
      await owned.addJob({ name: 'replacement-safe', prompt: 'run' });
      await owned.stop();
      await owned.stop();
      expect(close).toHaveBeenCalledOnce();
      expect(() => owned.start()).toThrow(
        'Scheduler has been stopped and cannot be restarted',
      );

      const replacement = createSchedulerLedger({ directory });
      expect(replacement.claimManual('replacement-safe', Date.now()).kind).toBe(
        'claimed',
      );
      replacement.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('getStats reflects runs after execution', async () => {
    chatFnBehavior = { ok: true, text: 'ok' };
    await scheduler.addJob({ name: 'stats-job', prompt: 'test' });
    await scheduler.runJob('stats-job');
    await new Promise((r) => setTimeout(r, 50));
    const stats = await scheduler.getStats();
    const jobStats = stats.jobs.find((j) => j.name === 'stats-job');
    expect(jobStats?.total).toBe(1);
    expect(jobStats?.successes).toBe(1);
    expect(jobStats?.success_rate).toBe(100);
  });
});

// ── BuiltinScheduler job-run logger.child correlation (archive#1897) ──

describe('BuiltinScheduler — job-run logger correlation', () => {
  let logDir: string;
  let loggedScheduler: InstanceType<typeof BuiltinScheduler>;

  beforeEach(() => {
    logDir = mkdtempSync(join(tmpdir(), 'scheduler-correlation-test-'));
    installServerLogSink({ directory: logDir });
    const realLogger = createLogger({
      name: 'scheduler-correlation-test',
      level: 'info',
    });
    loggedScheduler = createBuiltin({ logger: realLogger });
  });

  afterEach(async () => {
    await loggedScheduler.stop();
    resetServerLogSinkForTests();
    rmSync(logDir, { recursive: true, force: true });
  });

  test('a successful job run is retrievable via ServerLogReader keyed on its own jobRunId, with opaque job and run bindings intact', async () => {
    chatFnBehavior = { ok: true, text: 'ok' };
    const events: any[] = [];
    loggedScheduler.subscribe((d) => events.push(JSON.parse(d)));
    await loggedScheduler.addJob({ name: 'corr-success', prompt: 'go' });
    await loggedScheduler.runJob('corr-success');
    await new Promise((r) => setTimeout(r, 50));

    const started = events.find(
      (e) => e.event === 'job.started' && e.job === 'corr-success',
    );
    expect(started?.id).toBeTruthy();
    const jobRunId = started.id as string;

    const reader = createServerLogReader({ directory: logDir });
    const result = await reader.query({ q: jobRunId });
    expect(result.entries.length).toBeGreaterThanOrEqual(2); // started + completed
    for (const entry of result.entries) {
      expect(entry[SCHEDULER_LOG_BINDING_KEYS.JOB_ID]).toEqual(
        expect.any(String),
      );
      expect(entry[SCHEDULER_LOG_BINDING_KEYS.TARGET_KIND]).toBe('untargeted');
      expect(entry).not.toHaveProperty('station.scheduler.job_name');
      expect(entry[SCHEDULER_LOG_BINDING_KEYS.JOB_RUN_ID]).toBe(jobRunId);
    }
    expect(result.entries.some((e) => e.msg === 'Scheduler job started')).toBe(
      true,
    );
    expect(
      result.entries.some((e) => e.msg === 'Scheduler job completed'),
    ).toBe(true);
  });

  test('a failed job run logs a warning carrying the same jobRunId binding', async () => {
    chatFnBehavior = { ok: false, text: '' };
    const events: any[] = [];
    loggedScheduler.subscribe((d) => events.push(JSON.parse(d)));
    await loggedScheduler.addJob({ name: 'corr-fail', prompt: 'break' });
    await loggedScheduler.runJob('corr-fail');
    await new Promise((r) => setTimeout(r, 50));

    const started = events.find(
      (e) => e.event === 'job.started' && e.job === 'corr-fail',
    );
    const jobRunId = started.id as string;

    const reader = createServerLogReader({ directory: logDir });
    const result = await reader.query({ q: jobRunId, level: 'warn' });
    expect(result.entries.some((e) => e.msg === 'Scheduler job failed')).toBe(
      true,
    );
    expect(
      result.entries.every(
        (e) => e[SCHEDULER_LOG_BINDING_KEYS.JOB_RUN_ID] === jobRunId,
      ),
    ).toBe(true);
  });

  test('BuiltinScheduler constructed without a logger (existing behavior) executes jobs with zero change', async () => {
    const bare = createBuiltin();
    chatFnBehavior = { ok: true, text: 'still works' };
    await bare.addJob({ name: 'no-logger-job', prompt: 'go' });
    await bare.runJob('no-logger-job');
    await new Promise((r) => setTimeout(r, 50));
    const logs = await bare.getJobLogs('no-logger-job');
    expect(logs[0]?.success).toBe(true);
    await bare.stop();
  });
});

// ── SchedulerService ──

describe('SchedulerService', () => {
  let service: InstanceType<typeof SchedulerService>;

  beforeEach(() => {
    service = createSchedulerService();
  });

  afterEach(() => {
    // Stop the builtin scheduler's timer
    (service as any).builtin.stop();
  });

  test('listProviders includes built-in', () => {
    const providers = service.listProviders();
    expect(providers.length).toBeGreaterThanOrEqual(1);
    expect(providers.find((p) => p.id === 'built-in')).toBeDefined();
  });

  test('the weekly forecast omits a held Project schedule without disabling it', () => {
    const [held, active] = service.projectWeek(
      ['unavailable', undefined].map((hold) => ({
        provider: 'built-in',
        name: hold ?? 'active',
        enabled: true,
        prompt: 'brief',
        projectId: 'atlas',
        cron: '0 9 * * 1',
        ...(hold ? { projectHold: 'unavailable' as const } : {}),
      })),
      '2026-12-14',
    );
    expect(active?.weekOccurrences?.times).toEqual([
      '2026-12-14T09:00:00.000Z',
    ]);
    expect(held).toMatchObject({
      enabled: true,
      weekOccurrences: { times: [], truncated: false },
    });
  });

  test('addJob and listJobs round-trip', async () => {
    await service.addJob({ name: 'svc-job', prompt: 'hello' });
    const jobs = await service.listJobs();
    expect(jobs.some((j) => j.name === 'svc-job')).toBe(true);
  });

  test('editJob routes to correct provider', async () => {
    await service.addJob({ name: 'svc-edit', prompt: 'original' });
    await service.editJob('svc-edit', { prompt: 'changed' });
    const jobs = await service.listJobs();
    expect(jobs.find((j) => j.name === 'svc-edit')?.prompt).toBe('changed');
  });

  test('removeJob routes to correct provider', async () => {
    await service.addJob({ name: 'svc-rm', prompt: 'bye' });
    await service.removeJob('svc-rm');
    const jobs = await service.listJobs();
    expect(jobs.some((j) => j.name === 'svc-rm')).toBe(false);
  });

  test('removeJob throws for unknown job', async () => {
    await expect(service.removeJob('ghost')).rejects.toThrow();
  });

  test('keeps a deleted job receipt attributable through list, detail, and output reads', async () => {
    chatFnBehavior = { ok: true, text: 'historical scheduler output' };
    await service.addJob({ name: 'deleted-history', prompt: 'run' });
    await service.runJob('deleted-history');
    const log = (await service.getJobLogs('deleted-history'))[0]!;
    await service.removeJob('deleted-history');

    const runs = await service.listRunSummaries({ providerId: 'built-in' });
    const listed = runs.find((run) => run.metadata?.legacyLogId === log.id);
    expect(listed).toMatchObject({
      sourceId: 'deleted-history',
      metadata: { jobId: log.jobId },
    });
    const detail = await service.readRunSummary(listed!.runId);
    expect(detail).toMatchObject({
      runId: listed!.runId,
      sourceId: 'deleted-history',
    });
    expect(await service.readOutputRef(detail!.outputRef!)).toBe(
      'historical scheduler output',
    );
  });

  test('manual receipts correlate exactly to RunService detail for confirmed and indeterminate executions', async () => {
    chatFnBehavior = { ok: true, text: 'confirmed output' };
    await service.addJob({ name: 'manual-run-correlation', prompt: 'run' });
    const completed = await service.runJob('manual-run-correlation');
    if (!completed.runId) throw new Error('expected completed run identity');
    const completedRun = await service.readRunSummary(completed.runId);
    expect(completedRun).toMatchObject({
      runId: completed.runId,
      status: 'completed',
      sourceId: 'manual-run-correlation',
    });

    chatFnBehavior = { ok: false, text: '' };
    const indeterminate = await service.runJob('manual-run-correlation');
    if (!indeterminate.runId)
      throw new Error('expected indeterminate run identity');
    const indeterminateRun = await service.readRunSummary(indeterminate.runId);
    expect(indeterminate).toMatchObject({ outcome: 'indeterminate' });
    expect(indeterminateRun).toMatchObject({
      runId: indeterminate.runId,
      status: 'failed',
      failureKind: 'unknown',
      metadata: { schedulerState: 'indeterminate' },
    });
  });

  test('getStats returns successRate 0 when no runs', async () => {
    const stats = await service.getStats();
    expect(stats.summary.successRate).toBe(0);
  });

  test('getStatus includes built-in provider', async () => {
    const status = await service.getStatus();
    expect(status.providers['built-in']).toBeDefined();
    expect(status.providers['built-in'].running).toBe(true);
  });

  test('previewSchedule returns the requested count of consecutive UTC fire times', async () => {
    // Parse each preview rather than pattern-match it, and pin the schedule the
    // expression names: consecutive noons, 24h apart.
    const previews = await service.previewSchedule('0 12 * * *', 3);
    expect(previews).toHaveLength(3);
    for (const preview of previews) {
      expect(preview).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(new Date(preview).getUTCHours()).toBe(12);
    }
    expect(Date.parse(previews[1]) - Date.parse(previews[0])).toBe(
      24 * 60 * 60 * 1000,
    );
    expect(Date.parse(previews[2]) - Date.parse(previews[1])).toBe(
      24 * 60 * 60 * 1000,
    );
  });

  test('previewSchedule projects in the zone it is given', async () => {
    // #1536 D1: the zone is why this parameter exists — 22:00 UTC is 08:00 the
    // next day in Brisbane, so an unzoned projection of the same expression
    // names different instants.
    const [first] = await service.previewSchedule(
      '0 8 * * 1-5',
      1,
      'Australia/Brisbane',
    );
    const hourInZone = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Australia/Brisbane',
      hour: 'numeric',
      hour12: false,
    }).format(new Date(first));
    // `hour12: false` renders a padded 24-hour hour on this ICU build.
    expect(hourInZone.replace(/^0/, '')).toBe('8');
  });

  test.each([
    ['an unknown IANA zone', '0 8 * * 1-5', 'Mars/Olympus'],
    ['a cron field out of range', '0 99 * * *', undefined],
  ])(
    'previewSchedule refuses %s instead of throwing a RangeError',
    async (_label, cron, timezone) => {
      // #1536 R3: `nextOccurrences` throws a RangeError on an unknown zone, and
      // that reached the HTTP route as a 500 — an operator's typo reported as a
      // server fault. Validated here, once, so the MCP operator tool is covered
      // by the same check as the route.
      await expect(service.previewSchedule(cron, 3, timezone)).rejects.toThrow(
        /Invalid schedule/,
      );
    },
  );

  test('preserves authoritative completed and indeterminate provider outcomes when metrics throw', async () => {
    await service.addJob({ name: 'metric-job', prompt: 'run' });
    vi.spyOn(schedulerJobRuns, 'add').mockImplementation(() => {
      throw new Error('metrics unavailable');
    });
    vi.spyOn(schedulerJobDuration, 'record').mockImplementation(() => {
      throw new Error('metrics unavailable');
    });

    chatFnBehavior = { ok: true, text: 'completed by provider' };
    await expect(service.runJob('metric-job')).resolves.toMatchObject({
      outcome: 'completed',
      runId: expect.any(String),
    });
    chatFnBehavior = { ok: false, text: '' };
    await expect(service.runJob('metric-job')).resolves.toMatchObject({
      outcome: 'indeterminate',
      runId: expect.any(String),
    });
  });
});

// ── Route Handlers ──

/**
 * Display names a person could not read back as typed: blank, too long, a
 * line or paragraph break, a C1 control, a bidi override, or nothing visible.
 */
const UNREADABLE_DISPLAY_NAMES = [
  '   ',
  'x'.repeat(121),
  'two\nlines',
  'two\u2028lines',
  'two\u2029lines',
  'next\u0085line',
  'c1\u009Bcontrol',
  'invoice\u202Etxt.exe',
  '\u200B',
  'zero\u200Bwidth',
  '\uFE0F',
  'isolate\u2067txt\u2069',
  'word\u2060joiner',
  'soft\u00ADhyphen',
  // A subdivision flag: tag characters are refused, so it is too.
  'Flag \u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}',
  'note\uFFF9annotated\uFFFAgloss\uFFFB',
  'grapheme\u034Fjoiner',
  'vowel\u180Eseparator',
  // Only blank glyphs: Hangul fillers and the braille blank draw nothing.
  '\u3164',
  '\u115F\u1160',
  '\uFFA0\uFFA0',
  '\u2800',
];

describe('Scheduler Routes', () => {
  let service: InstanceType<typeof SchedulerService>;
  let app: ReturnType<typeof createSchedulerRoutes>;

  beforeEach(() => {
    service = createSchedulerService();
    app = createSchedulerRoutes(service, mockLogger);
  });

  async function jobNamed(name: string) {
    return (await service.listJobs()).find((job) => job.name === name);
  }

  afterEach(() => {
    (service as any).builtin.stop();
  });

  test('GET /providers returns provider list', async () => {
    const res = await app.request('/providers');
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(body.data.some((p: any) => p.id === 'built-in')).toBe(true);
  });

  test('POST /jobs creates a job', async () => {
    const res = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'route-job',
        prompt: 'test',
        cron: '0 * * * *',
      }),
    });
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(await jobNamed('route-job')).toMatchObject({
      prompt: 'test',
      cron: '0 * * * *',
    });
  });

  test('GET /jobs lists jobs', async () => {
    await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'list-me', prompt: 'test' }),
    });
    const res = await app.request('/jobs');
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(body.data.some((j: any) => j.name === 'list-me')).toBe(true);
  });

  test('PUT /jobs/:target edits a job', async () => {
    await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'edit-route', prompt: 'original' }),
    });
    const res = await app.request('/jobs/edit-route', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'updated' }),
    });
    expect((await json(res)).success).toBe(true);
    expect((await jobNamed('edit-route'))?.prompt).toBe('updated');
  });

  test('PUT /jobs/:target renames a job without changing its id or runs', async () => {
    const created = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'repo-digest',
        displayName: 'Repo digest',
        prompt: 'Summarize the repos',
      }),
    });
    expect((await json(created)).success).toBe(true);
    chatFnBehavior = { ok: true, text: 'digest written' };
    const ran = await app.request('/jobs/repo-digest/run', { method: 'POST' });
    expect((await json(ran)).data.receipt.outcome).toBe('completed');
    const before = await jobNamed('repo-digest');
    expect(before?.displayName).toBe('Repo digest');
    const runsBefore = (await json(await app.request('/jobs/repo-digest/logs')))
      .data;
    expect(runsBefore).toHaveLength(1);

    const res = await app.request('/jobs/repo-digest', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: '  Morning repo digest  ' }),
    });
    expect((await json(res)).success).toBe(true);

    const after = await jobNamed('repo-digest');
    expect(after).toMatchObject({
      name: 'repo-digest',
      displayName: 'Morning repo digest',
      prompt: 'Summarize the repos',
    });
    expect(after?.unattendedPrincipal).toEqual(before?.unattendedPrincipal);
    const runsAfter = (await json(await app.request('/jobs/repo-digest/logs')))
      .data;
    expect(runsAfter).toEqual(runsBefore);

    // Removing the display name shows the slug again; the job stays.
    await app.request('/jobs/repo-digest', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: null }),
    });
    const cleared = await jobNamed('repo-digest');
    expect(cleared?.displayName).toBeUndefined();
    expect(cleared?.unattendedPrincipal).toEqual(before?.unattendedPrincipal);
  });

  test('PUT /jobs/:target refuses a blank or multi-line display name', async () => {
    await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'keep-name',
        displayName: 'Keep',
        prompt: 'x',
      }),
    });
    for (const displayName of UNREADABLE_DISPLAY_NAMES) {
      const res = await app.request('/jobs/keep-name', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName }),
      });
      expect(res.status, JSON.stringify(displayName)).toBe(400);
    }
    expect((await jobNamed('keep-name'))?.displayName).toBe('Keep');
  });

  test('a display name over the length bound is refused with its own sentence', async () => {
    const tooLong = 'x'.repeat(121);
    const lengthSentence = 'A name can be at most 120 characters.';
    const created = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'long', displayName: tooLong, prompt: 'x' }),
    });
    expect(created.status).toBe(400);
    expect((await json(created)).details.fieldErrors.displayName).toEqual([
      lengthSentence,
    ]);
    await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'short',
        displayName: 'Short',
        prompt: 'x',
      }),
    });
    const renamed = await app.request('/jobs/short', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: tooLong }),
    });
    expect(renamed.status).toBe(400);
    expect((await json(renamed)).details.fieldErrors.displayName).toEqual([
      lengthSentence,
    ]);
  });

  test('POST /jobs refuses the same unreadable display names and creates nothing', async () => {
    for (const [index, displayName] of UNREADABLE_DISPLAY_NAMES.entries()) {
      const res = await app.request('/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `bad-name-${index}`,
          displayName,
          prompt: 'x',
        }),
      });
      expect(res.status, JSON.stringify(displayName)).toBe(400);
    }
    expect(await service.listJobs()).toEqual([]);
  });

  test('display names with emoji, joined emoji and marks are accepted on create and rename', async () => {
    const names = [
      'Digest 📬 weekly',
      'Family 👨\u200D👩\u200D👧 check-in',
      'Heart ❤\uFE0F review',
      'Café crème',
      // Persian needs the zero-width non-joiner.
      'می\u200Cخواهم',
      // Devanagari can use a zero-width joiner between letters.
      'क्\u200Dष report',
      // A skin-tone modifier inside a joined emoji.
      '👩🏽\u200D💻 dev',
      // Left-to-right and right-to-left marks.
      'Report \u200Eabc\u200F',
    ];
    for (const [index, displayName] of names.entries()) {
      const res = await app.request('/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `ok-${index}`, displayName, prompt: 'x' }),
      });
      expect(res.status, displayName).toBe(200);
      expect((await jobNamed(`ok-${index}`))?.displayName).toBe(displayName);
    }
    const renamed = await app.request('/jobs/ok-0', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Family 👨\u200D👩\u200D👧 digest' }),
    });
    expect(renamed.status).toBe(200);
    expect((await jobNamed('ok-0'))?.displayName).toBe(
      'Family 👨\u200D👩\u200D👧 digest',
    );
  });

  test('POST /jobs with only a display name gets an unused slug, even when the taken one is hidden from the caller', async () => {
    // A job in another person's chat: this request's default read rule does
    // not list it, and its slug is the one "Daily briefing" suggests.
    await service.addJob({
      name: 'daily-briefing',
      prompt: 'theirs',
      target: { kind: 'dedicated', agent: 'station' },
      createdBy: { userId: 'someone-else' },
    });
    const listed = await json(await app.request('/jobs'));
    expect(listed.data.map((job: { name: string }) => job.name)).not.toContain(
      'daily-briefing',
    );

    const res = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Daily briefing', prompt: 'mine' }),
    });
    expect(res.status).toBe(200);
    // The slug comes back as data; `output` stays the provider's text.
    expect((await json(res)).data).toEqual({
      output: "Job 'daily-briefing-2' created",
      name: 'daily-briefing-2',
    });
    expect(await jobNamed('daily-briefing-2')).toMatchObject({
      displayName: 'Daily briefing',
      prompt: 'mine',
    });
    expect((await jobNamed('daily-briefing'))?.prompt).toBe('theirs');
  });

  test('Station Control add_job creates a job from a display name alone, through the tool schema and this route', async () => {
    const { Client, InMemoryTransport } = await import(
      '@modelcontextprotocol/client'
    );
    const { createSelectedStationControlMcpServer } = await import(
      '../../tools/station-control-mcp-server.js'
    );
    const { stationControlCallerPrincipal, withStationControlCallerContext } =
      await import('../../tools/station-control-shared.js');
    const { STATION_CONTROL_OPERATOR_PRINCIPAL_ID } = await import(
      '../../tools/station-control-policy.js'
    );
    const apiBase = 'http://add-job-tool.local';
    vi.stubEnv('STATION_API_BASE', apiBase);
    // The tool's HTTP call reaches this file's real scheduler route.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          String(input instanceof Request ? input.url : input),
        );
        if (!url.pathname.startsWith('/scheduler/'))
          return Response.json({ success: false }, { status: 404 });
        return app.request(
          `${url.pathname.slice('/scheduler'.length)}${url.search}`,
          {
            method: init?.method,
            headers: { 'Content-Type': 'application/json' },
            body: init?.body,
          },
        );
      }),
    );
    const server = createSelectedStationControlMcpServer(
      undefined,
      undefined,
      'station-control',
      'bound',
    );
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'add-job-tool', version: '1' });
    await client.connect(clientTransport);
    const addJob = (args: Record<string, unknown>) =>
      withStationControlCallerContext(
        {
          token: undefined,
          resolve: () => ({
            sessionId: 'add-job-session',
            assurance: 'bound',
            principal: stationControlCallerPrincipal(
              STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
              'session-owner',
            ),
          }),
        },
        () => client.callTool({ name: 'add_job', arguments: args }),
      ) as Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
    try {
      const created = await addJob({
        displayName: 'Daily briefing',
        prompt: 'Summarize the day',
        schedule: { kind: 'every', everyMs: 3_600_000 },
      });
      expect(created.isError).toBeFalsy();
      expect(JSON.parse(created.content[0]!.text)).toMatchObject({
        success: true,
        data: { name: 'daily-briefing' },
      });
      expect(await jobNamed('daily-briefing')).toMatchObject({
        displayName: 'Daily briefing',
        prompt: 'Summarize the day',
      });

      // The route's own sentence, for a reordering mark and for a blank name.
      for (const displayName of ['invoice\u202Etxt.exe', '   ']) {
        const refused = await addJob({ displayName, prompt: 'x' });
        expect(refused.isError, JSON.stringify(displayName)).toBe(true);
        expect(refused.content[0]!.text).toContain(
          'A name needs a visible character and cannot contain line breaks or invisible formatting characters',
        );
      }
      const neither = await addJob({ prompt: 'x' });
      expect(neither.isError).toBe(true);
      expect(neither.content[0]!.text).toContain(
        'A job needs a name or a display name',
      );

      // The slug alone still works.
      const bySlug = await addJob({ name: 'slug-only', prompt: 'x' });
      expect(bySlug.isError).toBeFalsy();
      expect(await jobNamed('slug-only')).toMatchObject({ prompt: 'x' });
      expect((await service.listJobs()).map((job) => job.name).sort()).toEqual([
        'daily-briefing',
        'slug-only',
      ]);
    } finally {
      await client.close();
      await server.close();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  test('POST /jobs refuses an explicit slug that is taken, and a display name whose every slug is taken', async () => {
    await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'taken', prompt: 'first' }),
    });
    const explicit = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'taken',
        displayName: 'Taken',
        prompt: 'second',
      }),
    });
    expect(explicit.status).toBe(409);
    expect(await json(explicit)).toMatchObject({ code: 'job_name_taken' });
    expect((await jobNamed('taken'))?.prompt).toBe('first');

    // The bound is 50 slugs: `taken` and `taken-2` up to `taken-50`. A
    // literal, so a changed constant fails here rather than moving with it.
    expect(SCHEDULER_JOB_SLUG_ATTEMPTS).toBe(50);
    for (let suffix = 2; suffix <= 50; suffix += 1)
      await service.addJob({ name: `taken-${suffix}`, prompt: 'filler' });
    const exhausted = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Taken', prompt: 'third' }),
    });
    expect(exhausted.status).toBe(409);
    expect(await json(exhausted)).toEqual({
      success: false,
      code: 'job_name_taken',
      // A refusal made before anything was stored says so.
      persisted: false,
      error:
        "Too many automations already have names like 'Taken'. Choose a different name.",
    });
    expect(
      (await service.listJobs()).filter((job) => job.prompt === 'third'),
    ).toEqual([]);
  });

  test('creates an automation turned off, keeps it out of automatic dispatch, and refuses an enabled replay', async () => {
    vi.useFakeTimers();
    const invoke = vi.fn(async () => ({
      kind: 'completed' as const,
      output: 'fixture',
    }));
    const real = new SchedulerService({
      logger: mockLogger,
      builtin: {
        ledger: createSchedulerLedger({
          directory: join(tempDir, 'paused-route'),
        }),
        turnAdapter: { invoke },
      },
    });
    real.start();
    const routes = createSchedulerRoutes(real, mockLogger);
    const body = {
      name: 'paused-check',
      prompt: 'Check',
      schedule: { kind: 'every', everyMs: 1000 },
      enabled: false,
      requestKey: 'paused-create-key',
    };
    const create = (fields: Record<string, unknown>) =>
      routes.request('/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fields),
      });
    try {
      expect((await create(body)).status).toBe(200);
      expect((await real.listJobs())[0]?.enabled).toBe(false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(invoke).not.toHaveBeenCalled();
      expect(
        await json(await create({ ...body, enabled: true })),
      ).toMatchObject({ code: 'request_key_reused', persisted: false });
      expect(
        await json(
          await create({
            ...body,
            provider: 'unsupported',
            name: 'must-stay-off',
          }),
        ),
      ).toMatchObject({
        code: 'scheduler_paused_create_unsupported',
        persisted: false,
      });
      expect((await real.listJobs()).map(({ name }) => name)).toEqual([
        'paused-check',
      ]);
      expect(
        (await routes.request('/jobs/paused-check/enable', { method: 'PUT' }))
          .status,
      ).toBe(200);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      await real.stop();
      vi.useRealTimers();
    }
  });

  test('POST /jobs needs a slug or a display name', async () => {
    const res = await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'nameless' }),
    });
    expect(res.status).toBe(400);
    // A refusal made before anything was stored says so, so the form may
    // show its words; a 400 without the marker may not be this route's.
    expect(await json(res)).toMatchObject({ success: false, persisted: false });
    expect(await service.listJobs()).toEqual([]);
  });

  test('DELETE /jobs/:target removes a job', async () => {
    await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'del-route', prompt: 'bye' }),
    });
    expect(await jobNamed('del-route')).toBeDefined();
    const res = await app.request('/jobs/del-route', { method: 'DELETE' });
    expect((await json(res)).success).toBe(true);
    expect(await jobNamed('del-route')).toBeUndefined();
  });

  test('DELETE /jobs/:target returns 404 for a missing job', async () => {
    const res = await app.request('/jobs/nonexistent', { method: 'DELETE' });
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({
      success: false,
      error: 'Job not found',
    });
  });

  test('PUT /jobs/:target/enable enables a job', async () => {
    await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'enable-me', prompt: 'test' }),
    });
    await service.disableJob('enable-me');
    expect((await jobNamed('enable-me'))?.enabled).toBe(false);
    const res = await app.request('/jobs/enable-me/enable', { method: 'PUT' });
    expect((await json(res)).success).toBe(true);
    expect((await jobNamed('enable-me'))?.enabled).toBe(true);
  });

  test('PUT /jobs/:target/disable disables a job', async () => {
    await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'disable-me', prompt: 'test' }),
    });
    expect((await jobNamed('disable-me'))?.enabled).toBe(true);
    const res = await app.request('/jobs/disable-me/disable', {
      method: 'PUT',
    });
    expect((await json(res)).success).toBe(true);
    expect((await jobNamed('disable-me'))?.enabled).toBe(false);
  });

  test('GET /stats returns stats', async () => {
    const res = await app.request('/stats');
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(body.data.summary.successRate).toBe(0);
  });

  test('GET /status returns status', async () => {
    const res = await app.request('/status');
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(body.data.providers['built-in']).toBeDefined();
  });

  test('GET /jobs/preview-schedule returns times', async () => {
    const res = await app.request(
      '/jobs/preview-schedule?cron=0+*+*+*+*&count=3',
    );
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(3);
  });

  test('a wall-clock preset previews its wrapped phase across midnight and daylight saving', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-08T00:30:00-05:00'));
    try {
      const query = new URLSearchParams({
        cron: '15 3,9,15,21 * * *',
        count: '5',
        timezone: 'America/New_York',
      });
      const response = await app.request(`/jobs/preview-schedule?${query}`);
      expect(response.status).toBe(200);
      expect((await json(response)).data).toEqual([
        '2026-03-08T07:15:00.000Z',
        '2026-03-08T13:15:00.000Z',
        '2026-03-08T19:15:00.000Z',
        '2026-03-09T01:15:00.000Z',
        '2026-03-09T07:15:00.000Z',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('GET /jobs/preview-schedule requires cron param', async () => {
    const res = await app.request('/jobs/preview-schedule');
    expect(res.status).toBe(400);
  });

  test('GET /jobs/:target/logs returns logs', async () => {
    await app.request('/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'log-job', prompt: 'test' }),
    });
    const res = await app.request('/jobs/log-job/logs');
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(body.data).toEqual([]);
  });

  test('POST /webhook broadcasts event', async () => {
    const received: string[] = [];
    const unsubscribe = service.subscribe((data) => received.push(data));
    const res = await app.request('/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'job.completed', job: 'test' }),
    });
    unsubscribe();
    expect((await json(res)).success).toBe(true);
    expect(received.map((data) => JSON.parse(data))).toEqual([
      { event: 'job.completed', job: 'test' },
    ]);
  });

  test('a run key sent with the id of a job that has since been replaced is refused before any run starts', async () => {
    const post = (body: unknown) =>
      app.request('/jobs/swap-me/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    await service.addJob({ name: 'swap-me', prompt: 'first' });
    const firstId = (await jobNamed('swap-me'))?.unattendedPrincipal?.jobId;
    expect(firstId).toBeDefined();
    await service.removeJob('swap-me');
    await service.addJob({ name: 'swap-me', prompt: 'second' });

    const stale = await post({ requestKey: 'swap-key-0001', jobId: firstId });
    expect(stale.status).toBe(409);
    expect(await json(stale)).toMatchObject({
      success: false,
      code: 'request_key_job_mismatch',
      persisted: false,
    });
    expect(await service.getJobLogs('swap-me')).toEqual([]);

    // The job's own id, or none, runs as before.
    const currentId = (await jobNamed('swap-me'))?.unattendedPrincipal?.jobId;
    const current = await post({
      requestKey: 'swap-key-0002',
      jobId: currentId,
    });
    expect(current.status).not.toBe(409);
    expect(await service.getJobLogs('swap-me')).toHaveLength(1);
  });

  test('POST /jobs/:target/run returns 404 for a missing job', async () => {
    const res = await app.request('/jobs/ghost/run', { method: 'POST' });
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({
      success: false,
      error: 'Job not found',
    });
  });
});

describe('request keys', () => {
  const dir = () =>
    join(tempDir, `request-keys-${Math.random().toString(36).slice(2)}`);
  const make = (directory: string) =>
    new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory }),
      turnAdapter: {
        invoke: vi.fn().mockResolvedValue({ kind: 'completed', output: 'ok' }),
      },
    });
  const job = (overrides: Record<string, unknown> = {}) => ({
    displayName: 'Keyed',
    prompt: 'a',
    createdBy: { userId: 'person-1' },
    ...overrides,
  });

  test('a key is bound to what was asked: another intent under it is refused', async () => {
    const { SchedulerRequestKeyReusedError } = await import(
      '../scheduling/builtin-scheduler.js'
    );
    const scheduler = make(dir());
    try {
      await scheduler.createJob(job({ requestKey: 'key-intent-0001' }));
      await expect(
        scheduler.createJob(
          job({ requestKey: 'key-intent-0001', prompt: 'a different prompt' }),
        ),
      ).rejects.toBeInstanceOf(SchedulerRequestKeyReusedError);
      expect(await scheduler.listJobs()).toHaveLength(1);
    } finally {
      await scheduler.stop();
    }
  });

  test('two schedulers on one ledger answer the same key with one job, and a replay survives a restart', async () => {
    const directory = dir();
    const first = make(directory);
    const second = make(directory);
    try {
      const created = await first.createJob(
        job({ requestKey: 'key-race-00001' }),
      );
      const raced = await second.createJob(
        job({ requestKey: 'key-race-00001' }),
      );
      expect(raced).toEqual({ ...created, replayed: true });
      expect(await first.listJobs()).toHaveLength(1);
    } finally {
      await first.stop();
      await second.stop();
    }
    const restarted = make(directory);
    try {
      const again = await restarted.createJob(
        job({ requestKey: 'key-race-00001' }),
      );
      expect(again.replayed).toBe(true);
      expect(await restarted.listJobs()).toHaveLength(1);
    } finally {
      await restarted.stop();
    }
  });

  test('the key is in no public projection of the job, and is freed when the job is deleted', async () => {
    const scheduler = make(dir());
    try {
      const created = await scheduler.createJob(
        job({ requestKey: 'key-private-001' }),
      );
      const listed = JSON.stringify(await scheduler.listJobs());
      expect(listed).not.toContain('key-private-001');
      expect(listed).not.toContain('requestKey');
      await scheduler.removeJob(created.name);
      const again = await scheduler.createJob(
        job({ requestKey: 'key-private-001' }),
      );
      expect(again.replayed).toBeUndefined();
      expect(await scheduler.listJobs()).toHaveLength(1);
    } finally {
      await scheduler.stop();
    }
  });

  test('the same key on Run now is the same run: answered as it stands, never started twice', async () => {
    const invoke = vi
      .fn()
      .mockResolvedValue({ kind: 'failed', error: 'stream ended early' });
    const scheduler = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: dir() }),
      turnAdapter: { invoke },
    });
    try {
      await scheduler.addJob({ name: 'keyed-run', prompt: 'run' });
      const first = await scheduler.runJob(
        'keyed-run',
        undefined,
        'run-key-000001',
      );
      expect(first.outcome).toBe('failed');
      // The first answer was lost: the same key asks again.
      const again = await scheduler.runJob(
        'keyed-run',
        undefined,
        'run-key-000001',
      );
      expect(again).toMatchObject({ outcome: 'failed', runId: first.runId });
      expect(invoke).toHaveBeenCalledTimes(1);
      // Another key is another run.
      await scheduler.runJob('keyed-run', undefined, 'run-key-000002');
      expect(invoke).toHaveBeenCalledTimes(2);
    } finally {
      await scheduler.stop();
    }
  });

  test('the built-in scheduler says it replays keys', () => {
    expect(make(dir()).capabilities).toContain('request-key-replay');
  });

  test('it advertises the window a run key is answered in, beside the capability, and the listing carries it', async () => {
    const { RUN_REQUEST_KEY_RETENTION_MS } = await import(
      '../scheduling/scheduler-ledger.js'
    );
    const service = createSchedulerService();
    try {
      expect(
        (service as unknown as { builtin: { requestKeyReplayMs: number } })
          .builtin.requestKeyReplayMs,
      ).toBe(RUN_REQUEST_KEY_RETENTION_MS);
      expect(service.listProviders()).toEqual([
        expect.objectContaining({
          id: 'built-in',
          capabilities: expect.arrayContaining(['request-key-replay']),
          requestKeyReplayMs: RUN_REQUEST_KEY_RETENTION_MS,
        }),
      ]);
    } finally {
      await service.stop();
    }
  });

  const database = (directory: string) =>
    new DatabaseSync(join(directory, 'scheduler.sqlite'));

  test('a key an earlier version kept in the job’s data is moved, never read out, and replays the same job', async () => {
    const directory = dir();
    const first = make(directory);
    const created = await first.createJob(job());
    await first.stop();
    // The shape the previous head wrote: the key inside the job's own JSON,
    // and no binding.
    const raw = database(directory);
    raw.exec(
      `UPDATE scheduler_jobs SET data = json_set(data, '$.requestKey', 'legacy-key-0001')`,
    );
    raw.exec('DELETE FROM scheduler_request_keys');
    raw.close();

    const upgraded = make(directory);
    try {
      const listed = JSON.stringify(await upgraded.listJobs());
      expect(listed).not.toContain('legacy-key-0001');
      expect(listed).not.toContain('requestKey');
      // Whatever it was asked, a legacy key answers its own job and makes no
      // second one.
      const replay = await upgraded.createJob(
        job({ requestKey: 'legacy-key-0001', prompt: 'something else' }),
      );
      expect(replay).toEqual({ ...created, replayed: true });
      expect(await upgraded.listJobs()).toHaveLength(1);
    } finally {
      await upgraded.stop();
    }
    const after = database(directory);
    const stored = after
      .prepare('SELECT data FROM scheduler_jobs')
      .all() as Array<{ data: string }>;
    after.close();
    expect(stored.map((row) => row.data).join('')).not.toContain('requestKey');
  });

  test('a run key survives any number of newer keys, and is forgotten only after the retention window', async () => {
    const { RUN_REQUEST_KEY_RETENTION_MS } = await import(
      '../scheduling/scheduler-ledger.js'
    );
    const directory = dir();
    const invoke = vi
      .fn()
      .mockResolvedValue({ kind: 'completed', output: 'ok' });
    const scheduler = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory }),
      turnAdapter: { invoke },
    });
    try {
      await scheduler.addJob({ name: 'retained-run', prompt: 'run' });
      const first = await scheduler.runJob(
        'retained-run',
        undefined,
        'run-key-oldest-1',
      );
      // More keys than the earlier count limit ever kept.
      const raw = database(directory);
      const jobId = (
        raw.prepare('SELECT job_id FROM scheduler_jobs').get() as {
          job_id: string;
        }
      ).job_id;
      const insert = raw.prepare(
        `INSERT INTO scheduler_request_keys(kind, scope, request_key, job_id, fingerprint, run_id, created_ms)
         VALUES ('run', ?, ?, ?, '', 'fixture-run', ?)`,
      );
      for (let index = 0; index < 250; index += 1)
        insert.run(jobId, `newer-key-${index}`, jobId, Date.now());
      raw.close();
      // Another press binds a key and prunes: the oldest must outlive it.
      await scheduler.runJob('retained-run', undefined, 'run-key-trigger-1');
      expect(invoke).toHaveBeenCalledTimes(2);
      const again = await scheduler.runJob(
        'retained-run',
        undefined,
        'run-key-oldest-1',
      );
      expect(again.runId).toBe(first.runId);
      expect(invoke).toHaveBeenCalledTimes(2);

      // Older than the window, a key is no longer remembered: it is a new run.
      const aged = database(directory);
      aged
        .prepare(
          "UPDATE scheduler_request_keys SET created_ms = ? WHERE request_key = 'run-key-oldest-1'",
        )
        .run(Date.now() - RUN_REQUEST_KEY_RETENTION_MS - 1000);
      aged.close();
      const { SchedulerRequestKeyExpiredError } = await import(
        '../scheduling/builtin-scheduler.js'
      );
      await expect(
        scheduler.runJob('retained-run', undefined, 'run-key-oldest-1'),
      ).rejects.toBeInstanceOf(SchedulerRequestKeyExpiredError);
      // Refused, never started: the first press may have run.
      expect(invoke).toHaveBeenCalledTimes(2);

      // Long after, the key is forgotten and is a new run.
      const forgotten = database(directory);
      forgotten
        .prepare(
          "UPDATE scheduler_request_keys SET created_ms = ? WHERE request_key = 'run-key-oldest-1'",
        )
        .run(Date.now() - 3 * RUN_REQUEST_KEY_RETENTION_MS);
      forgotten.close();
      const fresh = await scheduler.runJob(
        'retained-run',
        undefined,
        'run-key-oldest-2',
      );
      expect(fresh.runId).not.toBe(first.runId);
      expect(invoke).toHaveBeenCalledTimes(3);
      const reused = await scheduler.runJob(
        'retained-run',
        undefined,
        'run-key-oldest-1',
      );
      expect(reused.runId).not.toBe(first.runId);
      expect(invoke).toHaveBeenCalledTimes(4);
    } finally {
      await scheduler.stop();
    }
  });

  test('an omitted default and the same value sent explicitly are one request', async () => {
    const scheduler = make(dir());
    try {
      const created = await scheduler.createJob(
        job({ requestKey: 'key-defaults-01' }),
      );
      const explicit = await scheduler.createJob(
        job({
          requestKey: 'key-defaults-01',
          notifyStart: false,
          retryCount: 0,
          retryDelaySecs: 0,
          trustAllTools: false,
        }),
      );
      expect(explicit).toEqual({ ...created, replayed: true });
      expect(await scheduler.listJobs()).toHaveLength(1);
      // A default changed is another request.
      const { SchedulerRequestKeyReusedError } = await import(
        '../scheduling/builtin-scheduler.js'
      );
      await expect(
        scheduler.createJob(
          job({ requestKey: 'key-defaults-01', retryCount: 1 }),
        ),
      ).rejects.toBeInstanceOf(SchedulerRequestKeyReusedError);
    } finally {
      await scheduler.stop();
    }
  });

  test('a job deleted by a version that does not know the keys takes them with it, and the key can be used again after the upgrade', async () => {
    const directory = dir();
    const first = make(directory);
    await first.createJob(job({ requestKey: 'key-rollback-01' }));
    await first.stop();
    // An earlier version deletes the job knowing nothing of the table. It
    // still enforces foreign keys, as this ledger always has.
    const old = database(directory);
    old.exec('PRAGMA foreign_keys = ON');
    old.exec('DELETE FROM scheduler_jobs');
    expect(
      (
        old
          .prepare('SELECT count(*) AS n FROM scheduler_request_keys')
          .get() as { n: number }
      ).n,
    ).toBe(0);
    // And one that did not enforce them leaves an orphan behind.
    old.exec('PRAGMA foreign_keys = OFF');
    old.exec(
      `INSERT INTO scheduler_request_keys(kind, scope, request_key, job_id, fingerprint, run_id, created_ms)
       VALUES ('create', 'person-1', 'key-rollback-01', 'gone-job', 'fingerprint', NULL, 0)`,
    );
    old.close();

    const upgraded = make(directory);
    try {
      const created = await upgraded.createJob(
        job({ requestKey: 'key-rollback-01' }),
      );
      expect(created.replayed).toBeUndefined();
      expect(await upgraded.listJobs()).toHaveLength(1);
    } finally {
      await upgraded.stop();
    }
    const check = database(directory);
    const orphans = check
      .prepare(
        'SELECT count(*) AS n FROM scheduler_request_keys k LEFT JOIN scheduler_jobs j ON j.job_id = k.job_id WHERE j.job_id IS NULL',
      )
      .get() as { n: number };
    check.close();
    expect(orphans.n).toBe(0);
  });

  test('a table from the previous version is rebuilt with its foreign key, keeping the keys whose job exists', async () => {
    const directory = dir();
    const first = make(directory);
    await first.createJob(job({ requestKey: 'key-upgrade-01' }));
    await first.stop();
    const raw = database(directory);
    raw.exec('PRAGMA foreign_keys = OFF');
    raw.exec('DROP TABLE scheduler_request_keys');
    raw.exec(`CREATE TABLE scheduler_request_keys (
      kind TEXT NOT NULL, scope TEXT NOT NULL, request_key TEXT NOT NULL,
      job_id TEXT NOT NULL, fingerprint TEXT NOT NULL, run_id TEXT,
      PRIMARY KEY (kind, scope, request_key))`);
    const jobId = (
      raw.prepare('SELECT job_id FROM scheduler_jobs').get() as {
        job_id: string;
      }
    ).job_id;
    raw
      .prepare(
        "INSERT INTO scheduler_request_keys VALUES ('create', 'person-1', 'key-upgrade-01', ?, 'fingerprint', NULL)",
      )
      .run(jobId);
    raw.exec(
      "INSERT INTO scheduler_request_keys VALUES ('create', 'person-1', 'key-orphan-01', 'gone-job', 'fingerprint', NULL)",
    );
    raw.close();

    const upgraded = make(directory);
    await upgraded.stop();
    const check = database(directory);
    const foreign = check
      .prepare(
        "SELECT count(*) AS n FROM pragma_foreign_key_list('scheduler_request_keys')",
      )
      .get() as { n: number };
    const keys = check
      .prepare('SELECT request_key FROM scheduler_request_keys')
      .all() as Array<{ request_key: string }>;
    check.close();
    expect(foreign.n).toBe(1);
    expect(keys.map((row) => row.request_key)).toEqual(['key-upgrade-01']);
  });

  test('two processes sending the same key at the same moment make one job', async () => {
    const directory = dir();
    mkdirSync(directory, { recursive: true });
    await make(directory).stop();
    const root = process.cwd();
    const code = `
      import { pathToFileURL } from 'node:url';
      import { join } from 'node:path';
      const [directory, root] = process.argv.slice(1);
      const load = (file) => import(pathToFileURL(join(root, file)).href);
      const { BuiltinScheduler } = await load('src-server/services/scheduling/builtin-scheduler.ts');
      const { createSchedulerLedger } = await load('src-server/services/scheduling/scheduler-ledger.ts');
      const scheduler = new BuiltinScheduler({
        ledger: createSchedulerLedger({ directory, busyTimeoutMs: 20000 }),
        turnAdapter: { invoke: async () => ({ kind: 'completed', output: 'ok' }) },
      });
      process.send({ ready: true });
      process.once('message', async () => {
        process.send({ submitting: true });
        try {
          const result = await scheduler.createJob({
            displayName: 'Simultaneous', prompt: 'Same intent.',
            requestKey: 'simultaneous-key', createdBy: { userId: 'person-1' },
          });
          process.send({ result });
        } catch (error) {
          process.send({ error: String(error) });
        } finally {
          await scheduler.stop();
          process.disconnect();
        }
      });
    `;
    const launch = () => {
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '--eval',
          code,
          directory,
          root,
        ],
        {
          cwd: root,
          stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
          windowsHide: true,
        },
      );
      const seen: Array<Record<string, unknown>> = [];
      const waiters: Array<() => void> = [];
      child.on('message', (message) => {
        seen.push(message as Record<string, unknown>);
        for (const wake of waiters.splice(0)) wake();
      });
      const exited = once(child, 'exit');
      const wait = async (key: string) => {
        for (;;) {
          const found = seen.find((message) => key in message);
          if (found) return found;
          await Promise.race([
            new Promise<void>((resolve) => waiters.push(resolve)),
            exited.then(([exitCode]) => {
              if (!seen.some((message) => key in message))
                throw new Error(`worker ended (${exitCode}) before ${key}`);
            }),
          ]);
        }
      };
      return { child, wait, exited };
    };
    const a = launch();
    const b = launch();
    const lock = database(directory);
    try {
      await Promise.all([a.wait('ready'), b.wait('ready')]);
      // The write lock is held while both processes submit, so neither can
      // insert before both have looked the key up.
      lock.exec('PRAGMA busy_timeout = 5000');
      lock.exec('BEGIN IMMEDIATE');
      a.child.send('go');
      b.child.send('go');
      await Promise.all([a.wait('submitting'), b.wait('submitting')]);
      await new Promise((resolve) => setTimeout(resolve, 700));
      lock.exec('COMMIT');
      const [first, second] = (await Promise.all([
        a.wait('result'),
        b.wait('result'),
      ])) as Array<{ result: { name: string; replayed?: boolean } }>;
      const count = (
        lock.prepare('SELECT count(*) AS n FROM scheduler_jobs').get() as {
          n: number;
        }
      ).n;
      expect(count).toBe(1);
      expect(first.result.name).toBe(second.result.name);
      expect(
        [first, second].filter((entry) => entry.result.replayed === true),
      ).toHaveLength(1);
    } finally {
      lock.close();
      for (const worker of [a, b])
        if (worker.child.exitCode === null) worker.child.kill('SIGKILL');
    }
  }, 120_000);
});
