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
import { isRecord } from '../../utils/is-record.js';
import { JsonFileStore } from '../infra/json-store.js';

export const TASK_BENCHMARK_RUN_STORE_FILE = 'task-benchmark-runs.json';

interface StoreData {
  version: 1;
  /** Task id → runs, oldest first. */
  tasks: Record<string, unknown>;
}

const ARM_STATES: readonly TaskBenchmarkReplayArmState[] = [
  'queued',
  'preparing',
  'running',
  'completed',
  'failed',
  'timed-out',
  'canceled',
  'not-started',
  'interrupted',
];
const FAILURES: readonly TaskBenchmarkReplayFailureCode[] = [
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
];
const PLAN_WARNINGS: readonly TaskBenchmarkReplayPlanWarning[] = [
  'engine-user-settings',
  'task-history-visible',
  'starting-ref-not-seen-on-remote',
];
const ACTIVE: readonly TaskBenchmarkReplayArmState[] = [
  'queued',
  'preparing',
  'running',
];

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;
const optionalText = (value: unknown) =>
  value === undefined || typeof value === 'string';
const optionalCount = (value: unknown) =>
  value === undefined ||
  (typeof value === 'number' && Number.isFinite(value) && value >= 0);

function validArm(value: unknown, index: number): boolean {
  if (!isRecord(value)) return false;
  const failure = value.failure;
  const observed = value.observed;
  const workspace = value.workspace;
  const verdict = value.humanVerdict;
  return (
    value.index === index &&
    text(value.label) &&
    optionalText(value.configuration) &&
    text(value.engine) &&
    text(value.model) &&
    TASK_BENCHMARK_REPLAY_APPROVAL_MODES.includes(
      value.approvalMode as 'ask',
    ) &&
    Array.isArray(value.warnings) &&
    value.warnings.every((w) => w === 'declared-model-differs') &&
    ARM_STATES.includes(value.state as TaskBenchmarkReplayArmState) &&
    (failure === undefined ||
      (isRecord(failure) &&
        FAILURES.includes(failure.code as TaskBenchmarkReplayFailureCode) &&
        optionalText(failure.detail))) &&
    optionalText(value.sessionId) &&
    (workspace === undefined ||
      (isRecord(workspace) &&
        text(workspace.branch) &&
        text(workspace.baseCommit) &&
        text(workspace.verifiedHead))) &&
    optionalText(value.startedAt) &&
    optionalText(value.endedAt) &&
    optionalCount(value.durationMs) &&
    (observed === undefined ||
      (isRecord(observed) &&
        optionalText(observed.reportedModel) &&
        optionalCount(observed.costUsd) &&
        optionalCount(observed.inputTokens) &&
        optionalCount(observed.outputTokens) &&
        optionalCount(observed.totalTokens))) &&
    (verdict === undefined ||
      (isRecord(verdict) &&
        (verdict.verdict === 'meets' || verdict.verdict === 'does-not-meet') &&
        optionalText(verdict.note) &&
        text(verdict.by) &&
        text(verdict.at)))
  );
}

function parseRun(
  taskId: string,
  value: unknown,
): TaskBenchmarkReplayRunRecord | undefined {
  if (!isRecord(value)) return undefined;
  if (
    !text(value.runId) ||
    value.taskId !== taskId ||
    !text(value.taskCreatedAt) ||
    !text(value.startedBy) ||
    !text(value.createdAt) ||
    !text(value.updatedAt) ||
    !['running', 'finished', 'canceled'].includes(value.state as string) ||
    !text(value.planDigest) ||
    !text(value.inputDigest) ||
    !text(value.promptSha256) ||
    !text(value.suiteSlug) ||
    !text(value.taskSlug) ||
    !text(value.title) ||
    !text(value.startingRef) ||
    !text(value.commit) ||
    !Array.isArray(value.planWarnings) ||
    !value.planWarnings.every((w) =>
      PLAN_WARNINGS.includes(w as TaskBenchmarkReplayPlanWarning),
    ) ||
    !isRecord(value.grader) ||
    value.grader.kind !== 'none' ||
    !isRecord(value.checks) ||
    value.checks.state !== 'not-run' ||
    !Array.isArray(value.arms) ||
    !value.arms.every(validArm)
  )
    return undefined;
  return structuredClone(value) as unknown as TaskBenchmarkReplayRunRecord;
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
        tasks: { ...data.tasks, [run.taskId]: [...kept, run] },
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
      const next = transition(structuredClone(runs[index]!));
      if (!parseRun(taskId, next))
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
