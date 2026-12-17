/**
 * The durable record of each benchmark replay of a done Task (#6583).
 *
 * Kept in its own home-root file (`task-benchmark-runs.json`), beside the
 * Task worktree record and for the same reason: the task store refuses
 * unknown fields, so nothing here rides on the Task record. Entries are keyed
 * by Task id and bound to the Task incarnation (`taskCreatedAt`); a Task
 * recreated under the same id sees none of an earlier one's runs.
 *
 * What is stored is the run's provenance and outcome: digests of the case
 * and the prompt (never the prompt, criteria or a transcript), each arm's
 * mapping, the receipt Station checked for its worktree, its chat's id, what
 * the engine reported and a person's verdict. Each arm's transcript stays
 * with its chat; each arm's worktree stays a worktree of that chat.
 *
 * A file that cannot be read reads as `unreadable`, never as "no runs", and
 * writes refuse it. An entry that does not validate is skipped on its own.
 */
import { join } from 'node:path';
import {
  TASK_BENCHMARK_REPLAY_APPROVAL_MODES,
  TASK_BENCHMARK_REPLAY_LIMITS,
  type TaskBenchmarkReplayArmRecord,
  type TaskBenchmarkReplayArmState,
  type TaskBenchmarkReplayFailureCode,
  type TaskBenchmarkReplayPlanWarning,
  type TaskBenchmarkReplayRunRecord,
} from '@kontourai/station-contracts/task-benchmark-replay';
import {
  acquireFileMutationLockAsync,
  type FileMutationLock,
} from '@kontourai/station-shared/lifecycle-events';
import { z } from 'zod/v3';
import { isRecord } from '../../utils/is-record.js';
import { JsonFileStore } from '../infra/json-store.js';

export const TASK_BENCHMARK_RUN_STORE_FILE = 'task-benchmark-runs.json';

interface StoreData {
  version: 1;
  /** Task id → runs, oldest first. */
  tasks: Record<string, unknown>;
}

const ARM_STATES = [
  'queued',
  'preparing',
  'running',
  'completed',
  'failed',
  'timed-out',
  'canceled',
  'not-started',
  'interrupted',
] as const satisfies readonly TaskBenchmarkReplayArmState[];
const FAILURES = [
  'workspace-refused',
  'unsafe-checkout',
  'isolation-mismatch',
  'engine-start-failed',
  'turn-failed',
  'stop-unconfirmed',
  'runtime-error',
  'authority-withdrawn',
  'stopped-after-earlier-failure',
  'station-restarted',
] as const satisfies readonly TaskBenchmarkReplayFailureCode[];
const PLAN_WARNINGS = [
  'engine-user-settings',
  'task-history-visible',
  'starting-ref-not-seen-on-remote',
] as const satisfies readonly TaskBenchmarkReplayPlanWarning[];
const ACTIVE: readonly TaskBenchmarkReplayArmState[] = [
  'queued',
  'preparing',
  'running',
];

// Run records are returned to clients. Reject unrecognized fields at every
// level so prompts, criteria and credentials cannot ride along with receipts.
const text = z.string().min(1);
const count = z.number().finite().nonnegative().optional();
const armSchema = z
  .object({
    index: z.number().int().nonnegative(),
    label: text,
    configuration: text.optional(),
    declared: z
      .object({
        worker: text,
        model: text.optional(),
        harness: z.object({ type: text, model: text }).strict().optional(),
      })
      .strict()
      .optional(),
    engine: text,
    model: text,
    approvalMode: z.enum(TASK_BENCHMARK_REPLAY_APPROVAL_MODES),
    warnings: z.array(z.literal('declared-model-differs')),
    state: z.enum(ARM_STATES),
    failure: z
      .object({ code: z.enum(FAILURES), detail: z.string().optional() })
      .strict()
      .optional(),
    sessionId: text.optional(),
    workspace: z
      .object({ branch: text, baseCommit: text, verifiedHead: text })
      .strict()
      .optional(),
    startedAt: text.optional(),
    endedAt: text.optional(),
    durationMs: count,
    observed: z
      .object({
        reportedModel: z.string().optional(),
        costUsd: count,
        inputTokens: count,
        outputTokens: count,
        totalTokens: count,
        worktree: z
          .object({ committed: z.boolean(), uncommitted: z.boolean() })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    humanVerdict: z
      .object({
        verdict: z.enum(['meets', 'does-not-meet']),
        note: z
          .string()
          .max(TASK_BENCHMARK_REPLAY_LIMITS.verdictNoteChars)
          .optional(),
        by: text,
        at: text,
      })
      .strict()
      .optional(),
  })
  .strict();

const runSchema = z
  .object({
    runId: text,
    taskId: text,
    taskCreatedAt: text,
    startedBy: text,
    createdAt: text,
    updatedAt: text,
    state: z.enum(['running', 'finished', 'canceled']),
    planDigest: text,
    inputDigest: text,
    promptSha256: text,
    suiteSlug: text,
    taskSlug: text,
    title: text,
    startingRef: text,
    commit: text,
    planWarnings: z.array(z.enum(PLAN_WARNINGS)),
    grader: z.object({ kind: z.literal('none') }).strict(),
    checks: z.object({ state: z.literal('not-run') }).strict(),
    arms: z
      .array(armSchema)
      .min(TASK_BENCHMARK_REPLAY_LIMITS.minArms)
      .max(TASK_BENCHMARK_REPLAY_LIMITS.maxArms),
  })
  .strict();

function parseRun(
  taskId: string,
  value: unknown,
): TaskBenchmarkReplayRunRecord | undefined {
  const parsed = runSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.taskId !== taskId ||
    !parsed.data.arms.every((arm, index) => arm.index === index)
  )
    return undefined;
  return parsed.data;
}

export type TaskBenchmarkRunsRead =
  | { state: 'listed'; runs: TaskBenchmarkReplayRunRecord[] }
  | { state: 'unreadable' };

export class TaskBenchmarkReplayStore {
  private readonly path: string;
  private readonly store: JsonFileStore<StoreData>;

  constructor(
    homeDir: string,
    private readonly acquireLock: FileMutationLock = acquireFileMutationLockAsync,
  ) {
    this.path = join(homeDir, TASK_BENCHMARK_RUN_STORE_FILE);
    this.store = new JsonFileStore<StoreData>(
      this.path,
      { version: 1, tasks: {} },
      { onCorruption: 'throw', durableAtomicWrite: true },
    );
  }

  private load(): StoreData {
    const data = this.store.read();
    if (!isRecord(data) || data.version !== 1 || !isRecord(data.tasks))
      throw new Error('Task benchmark run store is not readable');
    return data;
  }

  private runsOf(data: StoreData, taskId: string) {
    const runs = data.tasks[taskId];
    return Array.isArray(runs)
      ? runs.flatMap((run) => {
          const parsed = parseRun(taskId, run);
          return parsed ? [parsed] : [];
        })
      : [];
  }

  /** This Task incarnation's runs, oldest first. */
  list(taskId: string, taskCreatedAt: string): TaskBenchmarkRunsRead {
    let data: StoreData;
    try {
      data = this.load();
    } catch {
      return { state: 'unreadable' };
    }
    return {
      state: 'listed',
      runs: this.runsOf(data, taskId).filter(
        (run) => run.taskCreatedAt === taskCreatedAt,
      ),
    };
  }

  read(
    taskId: string,
    taskCreatedAt: string,
    runId: string,
  ): TaskBenchmarkReplayRunRecord | undefined {
    const listed = this.list(taskId, taskCreatedAt);
    return listed.state === 'listed'
      ? listed.runs.find((run) => run.runId === runId)
      : undefined;
  }

  /**
   * Adds a run. Refused while another run of this Task incarnation is under
   * way, so arms of two runs never share the starting state's queue. Keeps
   * at most {@link TASK_BENCHMARK_REPLAY_LIMITS} `runsPerTask`, dropping the
   * oldest finished runs; when every kept run is still under way, refused.
   */
  async add(
    run: TaskBenchmarkReplayRunRecord,
  ): Promise<'added' | 'busy' | 'full'> {
    const release = await this.acquireLock(`${this.path}.mutation`);
    try {
      const data = this.load();
      const checked = parseRun(run.taskId, run);
      if (!checked) throw new Error('Task benchmark run is not valid');
      const all = this.runsOf(data, run.taskId);
      const mine = all.filter((r) => r.taskCreatedAt === run.taskCreatedAt);
      if (mine.some((r) => r.state === 'running')) return 'busy';
      const kept = [...mine];
      while (kept.length >= TASK_BENCHMARK_REPLAY_LIMITS.runsPerTask) {
        const oldest = kept.findIndex((r) => r.state !== 'running');
        if (oldest < 0) return 'full';
        kept.splice(oldest, 1);
      }
      // Runs of an earlier incarnation of this id are not this Task's.
      this.store.write({
        version: 1,
        tasks: { ...data.tasks, [run.taskId]: [...kept, checked] },
      });
      return 'added';
    } finally {
      await release();
    }
  }

  /** Applies `transition` to one run under the store's lock. */
  async update(
    taskId: string,
    taskCreatedAt: string,
    runId: string,
    transition: (
      run: TaskBenchmarkReplayRunRecord,
    ) => TaskBenchmarkReplayRunRecord,
  ): Promise<TaskBenchmarkReplayRunRecord | undefined> {
    const release = await this.acquireLock(`${this.path}.mutation`);
    try {
      const data = this.load();
      const runs = this.runsOf(data, taskId);
      const index = runs.findIndex(
        (run) => run.runId === runId && run.taskCreatedAt === taskCreatedAt,
      );
      if (index < 0) return undefined;
      const next = parseRun(taskId, transition(runs[index]!));
      if (!next || next.runId !== runId || next.taskCreatedAt !== taskCreatedAt)
        throw new Error('Task benchmark run update is not valid');
      runs[index] = next;
      this.store.write({
        version: 1,
        tasks: { ...data.tasks, [taskId]: runs },
      });
      return next;
    } finally {
      await release();
    }
  }

  /**
   * After a restart nothing of an earlier process is still running an arm:
   * every arm still under way reads `interrupted` and its run finished.
   * Never reads as success. Runs this process owns are passed as `live`.
   */
  async settleOrphans(
    readLive: () => ReadonlySet<string>,
    now: Date,
  ): Promise<number> {
    const release = await this.acquireLock(`${this.path}.mutation`);
    try {
      let data: StoreData;
      try {
        data = this.load();
      } catch {
        return 0;
      }
      // A launch may finish registering while this read waits for the lock.
      const live = readLive();
      let settled = 0;
      const tasks: Record<string, unknown> = { ...data.tasks };
      for (const taskId of Object.keys(data.tasks)) {
        const runs = this.runsOf(data, taskId);
        let changed = false;
        for (const run of runs) {
          if (run.state !== 'running' || live.has(run.runId)) continue;
          changed = true;
          settled += 1;
          run.state = 'finished';
          run.updatedAt = now.toISOString();
          run.arms = run.arms.map(
            (arm): TaskBenchmarkReplayArmRecord =>
              ACTIVE.includes(arm.state)
                ? {
                    ...arm,
                    state:
                      arm.state === 'queued' ? 'not-started' : 'interrupted',
                    failure: { code: 'station-restarted' },
                    endedAt: arm.endedAt ?? now.toISOString(),
                  }
                : arm,
          );
        }
        if (changed) tasks[taskId] = runs;
      }
      if (settled > 0) this.store.write({ version: 1, tasks });
      return settled;
    } finally {
      await release();
    }
  }
}
