/**
 * Runs the arms of one benchmark replay of a done Task (#6583, second
 * slice) through Station's existing owners, and records what happened.
 *
 * For each arm, in order:
 * 1. The isolated workspace owner (`WorktreeProvisioningService.provision`)
 *    creates a new worktree for the arm's own chat at the exact starting
 *    commit, resolved in the local repository. Nothing is fetched. The
 *    Project folder's uncommitted changes are not the case's input, so they
 *    are left out rather than refusing the arm.
 * 2. Station checks the receipt before going on: a worktree that belongs to
 *    the arm's chat, in the Task's repository, at the starting commit, with
 *    no changed files and no submodules, and not the Task's own checkout,
 *    the Project folder or the repository itself. Git's own state is read
 *    back through the owner's hardened inspection, never assumed.
 * 3. The execution-workspace binding admits that worktree as the chat's
 *    folder, re-verified against Git, and the Session owner starts the
 *    chosen engine and model there: no Agent, no Task binding, no Project
 *    brief or memory. The started chat must report the same engine and
 *    folder.
 * 4. The chat receives the task prompt, and nothing else.
 *
 * A failed receipt stops later arms from starting; arms already running
 * continue. Every step rechecks the run's authority (both previews on, the
 * Task unchanged and done, the operator's access) and an arm stops when it
 * is withdrawn. Station runs no suite commands and no grader; it records
 * the engine's own reports, leaving a figure out when none was reported.
 */
import { randomUUID } from 'node:crypto';
import type { OrchestrationCommand } from '@kontourai/station-contracts/orchestration';
import type { EngineId } from '@kontourai/station-contracts/provider';
import { REPORTED_MODEL_METADATA_KEY } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type {
  TaskBenchmarkReplayArmRecord,
  TaskBenchmarkReplayFailureCode,
  TaskBenchmarkReplayObserved,
  TaskBenchmarkReplayRunRecord,
} from '@kontourai/station-contracts/task-benchmark-replay';
import { TASK_BENCHMARK_REPLAY_LIMITS } from '@kontourai/station-contracts/task-benchmark-replay';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import type { WorktreeSessionMetadata } from '@kontourai/station-contracts/workspace-isolation';
import { foldUsageEvents } from '@kontourai/station-shared/usage-fold';
import { errorMessage } from '../../utils/error-message.js';
import { canonicalPathThroughExistingAncestor } from '../../utils/path-containment.js';
import type { captureExecutionWorkspaceBinding } from '../orchestration/execution-workspace-binding.js';
import {
  type SessionWorktreeInspection,
  WorktreePreparationError,
  type WorktreeProvisioningService,
  WorktreeRepositoryConfigError,
} from '../projects/worktree-provisioning-service.js';
import type { TaskBenchmarkReplayStore } from './task-benchmark-replay-store.js';

/** Session start metadata naming the run and arm a chat belongs to. */
export const TASK_BENCHMARK_REPLAY_SESSION_METADATA_KEY =
  'stationBenchmarkReplay' as const;

/** The orchestration seam an arm uses; `OrchestrationService` provides it. */
export interface TaskBenchmarkReplayOrchestrationPort {
  dispatchWithReceipt(
    command: OrchestrationCommand,
    context?: { userId?: string },
    internal?: {
      executionWorkspace?: Awaited<
        ReturnType<typeof captureExecutionWorkspaceBinding>
      >;
      omitProjectSessionContext?: true;
    },
  ): Promise<{ result: unknown }>;
  dispatch(
    command: OrchestrationCommand,
    context?: { userId?: string },
  ): Promise<unknown>;
  readSessionEventPage(
    threadId: string,
    options: {
      afterSequence: number;
      limit: number;
      authority: typeof INTERNAL_SESSION_READ_SCOPE;
    },
  ): Promise<{
    events: Array<{ sequence: number; event: CanonicalRuntimeEvent }>;
    hasMore: boolean;
  } | null>;
}

export interface TaskBenchmarkReplayRunnerDeps {
  store: TaskBenchmarkReplayStore;
  worktrees: Pick<
    WorktreeProvisioningService,
    'provision' | 'inspectSessionWorktree'
  >;
  captureBinding: typeof captureExecutionWorkspaceBinding;
  orchestration: TaskBenchmarkReplayOrchestrationPort;
  now?: () => Date;
  armTimeoutMs?: number;
  pollMs?: number;
  stopTimeoutMs?: number;
  logger?: { warn(message: string, meta?: Record<string, unknown>): void };
}

export interface TaskBenchmarkReplayRunInput {
  run: TaskBenchmarkReplayRunRecord;
  /** The exact task prompt; the only text an arm's chat receives. */
  prompt: string;
  principalId: string;
  projectSlug: string;
  projectDirectory: string;
  /** The repository the Task's own worktree record names. */
  repoPath: string;
  /** The Task's own worktree folder, which no arm may use. */
  taskWorktreePath: string;
  /** Read again before each step; false withdraws the run. */
  stillAuthorized(): boolean;
}

type ArmEnd = {
  state: TaskBenchmarkReplayArmRecord['state'];
  failure?: TaskBenchmarkReplayFailureCode;
  detail?: string;
};

function samePath(a: string, b: string): boolean {
  try {
    return (
      canonicalPathThroughExistingAncestor(a) ===
      canonicalPathThroughExistingAncestor(b)
    );
  } catch {
    return a === b;
  }
}

/** Why a worktree is not an acceptable arm workspace, or undefined. */
function receiptProblem(
  metadata: WorktreeSessionMetadata | null,
  inspection: SessionWorktreeInspection | undefined,
  input: TaskBenchmarkReplayRunInput,
): string | undefined {
  const commit = input.run.commit;
  if (metadata?.mode !== 'worktree') return 'not-a-worktree';
  if (metadata.owner !== undefined) return 'not-the-arm-chat-worktree';
  if (metadata.baseCommit?.toLowerCase() !== commit) return 'wrong-commit';
  if (!samePath(metadata.repoPath, input.repoPath)) return 'other-repository';
  if (
    [input.taskWorktreePath, input.projectDirectory, input.repoPath].some(
      (shared) => samePath(metadata.path, shared),
    )
  )
    return 'shared-checkout';
  if (inspection?.kind !== 'present') return 'not-present';
  if (inspection.head.toLowerCase() !== commit) return 'wrong-commit';
  if (inspection.dirty) return 'changed-files';
  if (inspection.containsSubmodules) return 'submodules';
  if (inspection.checkedOutElsewhere) return 'branch-in-use';
  return undefined;
}

function isSessionFor(
  value: unknown,
  threadId: string,
): value is { threadId: string; provider: string; cwd?: string } {
  return Boolean(
    value &&
      typeof value === 'object' &&
      (value as { threadId?: unknown }).threadId === threadId &&
      typeof (value as { provider?: unknown }).provider === 'string',
  );
}

function turnIdOf(value: unknown, threadId: string): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const result = value as { threadId?: unknown; turnId?: unknown };
  return result.threadId === threadId &&
    typeof result.turnId === 'string' &&
    result.turnId
    ? result.turnId
    : undefined;
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    timer.unref?.();
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

function observedFrom(
  events: readonly CanonicalRuntimeEvent[],
  turnId: string,
): Omit<TaskBenchmarkReplayObserved, 'worktree'> {
  const usage = foldUsageEvents([...events]);
  const completed = events.find(
    (event) => event.method === 'turn.completed' && event.turnId === turnId,
  );
  const reported =
    completed?.method === 'turn.completed'
      ? completed.metadata?.[REPORTED_MODEL_METADATA_KEY]
      : undefined;
  return {
    ...(typeof reported === 'string' && reported
      ? { reportedModel: reported }
      : {}),
    ...(usage.reportedCostUsd !== undefined
      ? { costUsd: usage.reportedCostUsd }
      : {}),
    ...(usage.inputTokens !== undefined
      ? { inputTokens: usage.inputTokens }
      : {}),
    ...(usage.outputTokens !== undefined
      ? { outputTokens: usage.outputTokens }
      : {}),
    ...(usage.totalTokens !== undefined
      ? { totalTokens: usage.totalTokens }
      : {}),
  };
}

export class TaskBenchmarkReplayRunner {
  private readonly live = new Map<string, AbortController>();
  private readonly now: () => Date;
  private readonly armTimeoutMs: number;
  private readonly pollMs: number;
  private readonly stopTimeoutMs: number;

  constructor(private readonly deps: TaskBenchmarkReplayRunnerDeps) {
    this.now = deps.now ?? (() => new Date());
    this.armTimeoutMs =
      deps.armTimeoutMs ?? TASK_BENCHMARK_REPLAY_LIMITS.armTimeoutMs;
    this.pollMs = deps.pollMs ?? 500;
    this.stopTimeoutMs = deps.stopTimeoutMs ?? 10_000;
  }

  /** Runs this process owns; anything else recorded as running is orphaned. */
  liveRunIds(): ReadonlySet<string> {
    return new Set(this.live.keys());
  }

  /** Stop a run this process owns. False when it is not running here. */
  cancel(runId: string): boolean {
    const controller = this.live.get(runId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  /** Starts the run's arms; resolves when every arm has ended. */
  run(input: TaskBenchmarkReplayRunInput): Promise<void> {
    const controller = new AbortController();
    this.live.set(input.run.runId, controller);
    return this.execute(input, controller.signal).finally(() => {
      this.live.delete(input.run.runId);
    });
  }

  private async setArm(
    input: TaskBenchmarkReplayRunInput,
    index: number,
    change: Partial<TaskBenchmarkReplayArmRecord>,
  ): Promise<void> {
    const { run } = input;
    try {
      await this.deps.store.update(
        run.taskId,
        run.taskCreatedAt,
        run.runId,
        (current) => ({
          ...current,
          updatedAt: this.now().toISOString(),
          arms: current.arms.map((arm) =>
            arm.index === index ? { ...arm, ...change } : arm,
          ),
        }),
      );
    } catch (error) {
      this.deps.logger?.warn('Task benchmark run could not be recorded', {
        runId: run.runId,
        arm: index,
        error: errorMessage(error),
      });
    }
  }

  private async endArm(
    input: TaskBenchmarkReplayRunInput,
    index: number,
    end: ArmEnd,
    extra: Partial<TaskBenchmarkReplayArmRecord> = {},
  ) {
    await this.setArm(input, index, {
      ...extra,
      state: end.state,
      ...(end.failure
        ? {
            failure: {
              code: end.failure,
              ...(end.detail ? { detail: end.detail } : {}),
            },
          }
        : {}),
      endedAt: this.now().toISOString(),
    });
  }

  private async execute(
    input: TaskBenchmarkReplayRunInput,
    signal: AbortSignal,
  ): Promise<void> {
    const waits: Promise<void>[] = [];
    let stopReason: TaskBenchmarkReplayFailureCode | undefined;
    for (const arm of input.run.arms) {
      if (signal.aborted) {
        await this.endArm(input, arm.index, { state: 'canceled' });
        continue;
      }
      if (!stopReason && !input.stillAuthorized())
        stopReason = 'authority-withdrawn';
      if (stopReason) {
        await this.endArm(input, arm.index, {
          state: 'not-started',
          failure: stopReason,
        });
        continue;
      }
      const started = await this.startArm(input, arm, signal);
      if (started.kind === 'running') waits.push(started.wait);
      else if (started.kind === 'isolation-failed')
        stopReason = 'stopped-after-earlier-failure';
    }
    await Promise.all(waits);
    try {
      await this.deps.store.update(
        input.run.taskId,
        input.run.taskCreatedAt,
        input.run.runId,
        (current) => ({
          ...current,
          state: signal.aborted ? 'canceled' : 'finished',
          updatedAt: this.now().toISOString(),
        }),
      );
    } catch (error) {
      this.deps.logger?.warn('Task benchmark run could not be closed', {
        runId: input.run.runId,
        error: errorMessage(error),
      });
    }
  }

  private async stop(threadId: string, userId: string): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.deps.orchestration.dispatch(
          { type: 'stopSession', threadId },
          { userId },
        ),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('stop timed out')),
            this.stopTimeoutMs,
          );
          timer.unref?.();
        }),
      ]);
      return true;
    } catch (error) {
      this.deps.logger?.warn('Task benchmark arm chat did not stop', {
        threadId,
        error: errorMessage(error),
      });
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async startArm(
    input: TaskBenchmarkReplayRunInput,
    arm: TaskBenchmarkReplayArmRecord,
    signal: AbortSignal,
  ): Promise<
    | { kind: 'running'; wait: Promise<void> }
    | { kind: 'isolation-failed' }
    | { kind: 'failed' }
  > {
    const { run } = input;
    const threadId = `benchmark-${randomUUID()}`;
    await this.setArm(input, arm.index, {
      state: 'preparing',
      startedAt: this.now().toISOString(),
    });
    let metadata: WorktreeSessionMetadata | null;
    try {
      metadata = await this.deps.worktrees.provision({
        repoPath: input.repoPath,
        threadId,
        providerKind: arm.engine as EngineId,
        isolation: {
          mode: 'worktree',
          policy: {
            baseRef: run.commit,
            cleanupOnCompletion: false,
            preserveOnFailure: true,
          },
        },
        excludeUncommittedSource: true,
        signal,
      });
    } catch (error) {
      const code: TaskBenchmarkReplayFailureCode =
        error instanceof WorktreeRepositoryConfigError
          ? 'unsafe-checkout'
          : 'workspace-refused';
      await this.endArm(
        input,
        arm.index,
        signal.aborted
          ? { state: 'canceled' }
          : {
              state: 'failed',
              failure: code,
              ...(error instanceof WorktreePreparationError
                ? { detail: error.refusal.code }
                : {}),
            },
      );
      return { kind: 'isolation-failed' };
    }
    let inspection: SessionWorktreeInspection | undefined;
    try {
      inspection = metadata
        ? await this.deps.worktrees.inspectSessionWorktree(metadata, threadId)
        : undefined;
    } catch {
      inspection = undefined;
    }
    const problem = receiptProblem(metadata, inspection, input);
    if (problem || !metadata || inspection?.kind !== 'present') {
      await this.endArm(input, arm.index, {
        state: 'failed',
        failure: 'isolation-mismatch',
        detail: problem ?? 'not-present',
      });
      return { kind: 'isolation-failed' };
    }
    const workspace = {
      branch: metadata.branch,
      baseCommit: run.commit,
      verifiedHead: inspection.head.toLowerCase(),
    };
    let binding: Awaited<ReturnType<typeof captureExecutionWorkspaceBinding>>;
    try {
      binding = await this.deps.captureBinding({
        threadId,
        ownerThreadId: threadId,
        projectSlug: input.projectSlug,
        cwd: metadata.path,
        sourceProjectDirectory: input.projectDirectory,
        worktree: metadata,
      });
    } catch {
      await this.endArm(
        input,
        arm.index,
        { state: 'failed', failure: 'isolation-mismatch', detail: 'binding' },
        { workspace },
      );
      return { kind: 'isolation-failed' };
    }
    if (signal.aborted || !input.stillAuthorized()) {
      await this.endArm(
        input,
        arm.index,
        signal.aborted
          ? { state: 'canceled' }
          : { state: 'not-started', failure: 'authority-withdrawn' },
        { workspace },
      );
      return { kind: 'failed' };
    }
    const stopBeforeTurn = async (end: ArmEnd) => {
      const stopped = await this.stop(threadId, input.principalId);
      await this.endArm(
        input,
        arm.index,
        stopped ? end : { state: 'failed', failure: 'stop-unconfirmed' },
        { workspace, sessionId: threadId },
      );
      return {
        kind:
          stopped && end.failure !== 'isolation-mismatch'
            ? ('failed' as const)
            : ('isolation-failed' as const),
      };
    };
    let session: unknown;
    try {
      session = (
        await this.deps.orchestration.dispatchWithReceipt(
          {
            type: 'startSession',
            input: {
              threadId,
              provider: arm.engine as EngineId,
              modelId: arm.model,
              cwd: metadata.path,
              workspaceIsolation: { mode: 'worktree' },
              // The arm's chat is the operator's to open and continue.
              persistSession: true,
              modelOptions: { approvalMode: arm.approvalMode },
              metadata: {
                projectSlug: input.projectSlug,
                userId: input.principalId,
                worktree: metadata,
                workspaceIsolation: { mode: 'worktree' },
                [TASK_BENCHMARK_REPLAY_SESSION_METADATA_KEY]: {
                  runId: run.runId,
                  arm: arm.index,
                },
              },
            },
          },
          { userId: input.principalId },
          { executionWorkspace: binding, omitProjectSessionContext: true },
        )
      ).result;
    } catch (error) {
      this.deps.logger?.warn('Task benchmark arm chat did not start', {
        runId: run.runId,
        arm: arm.index,
        error: errorMessage(error),
      });
      // A start can fail after the engine began; stop exactly this chat.
      return stopBeforeTurn(
        signal.aborted
          ? { state: 'canceled' }
          : { state: 'failed', failure: 'engine-start-failed' },
      );
    }
    if (
      !isSessionFor(session, threadId) ||
      session.provider !== arm.engine ||
      !session.cwd ||
      !samePath(session.cwd, metadata.path)
    ) {
      return stopBeforeTurn({
        state: 'failed',
        failure: 'isolation-mismatch',
        detail: 'chat',
      });
    }
    // Starting an engine may take long enough for cancellation, a preview
    // change or an access revocation. No prompt has crossed that boundary yet.
    if (signal.aborted || !input.stillAuthorized()) {
      return stopBeforeTurn(
        signal.aborted
          ? { state: 'canceled' }
          : { state: 'not-started', failure: 'authority-withdrawn' },
      );
    }
    let turnId: string | undefined;
    try {
      turnId = turnIdOf(
        (
          await this.deps.orchestration.dispatchWithReceipt(
            {
              type: 'sendTurn',
              input: {
                threadId,
                input: input.prompt,
                clientTurnId: `benchmark:${run.runId}:${arm.index}`,
              },
            },
            { userId: input.principalId },
          )
        ).result,
        threadId,
      );
    } catch {
      turnId = undefined;
    }
    if (!turnId) {
      return stopBeforeTurn({ state: 'failed', failure: 'turn-failed' });
    }
    const sentAt = Date.now();
    await this.setArm(input, arm.index, {
      state: 'running',
      sessionId: threadId,
      workspace,
    });
    return {
      kind: 'running',
      wait: this.waitForArm(input, arm.index, threadId, turnId, metadata, {
        signal,
        sentAt,
      }),
    };
  }

  private async waitForArm(
    input: TaskBenchmarkReplayRunInput,
    index: number,
    threadId: string,
    turnId: string,
    metadata: WorktreeSessionMetadata,
    timing: { signal: AbortSignal; sentAt: number },
  ): Promise<void> {
    const events: CanonicalRuntimeEvent[] = [];
    let afterSequence = 0;
    let end: ArmEnd | undefined;
    const deadline = timing.sentAt + this.armTimeoutMs;
    try {
      while (!end) {
        if (timing.signal.aborted) {
          end = { state: 'canceled' };
          break;
        }
        const page = await this.deps.orchestration.readSessionEventPage(
          threadId,
          { afterSequence, limit: 200, authority: INTERNAL_SESSION_READ_SCOPE },
        );
        if (!page) {
          end = { state: 'failed', failure: 'runtime-error', detail: 'gone' };
          break;
        }
        for (const entry of page.events) {
          afterSequence = Math.max(afterSequence, entry.sequence);
          const event = entry.event;
          events.push(event);
          if (event.method === 'turn.completed' && event.turnId === turnId)
            end = { state: 'completed' };
          else if (event.method === 'turn.aborted' && event.turnId === turnId)
            end = { state: 'failed', failure: 'turn-failed' };
          else if (
            event.method === 'runtime.error' ||
            event.method === 'session.exited'
          )
            end = { state: 'failed', failure: 'runtime-error' };
          if (end) break;
        }
        if (end) break;
        // A turn that already ended keeps its outcome; otherwise a withdrawn
        // authority or the deadline stops it.
        if (!input.stillAuthorized()) {
          end = { state: 'failed', failure: 'authority-withdrawn' };
          break;
        }
        if (Date.now() > deadline) {
          end = { state: 'timed-out' };
          break;
        }
        if (!page.hasMore) await delay(this.pollMs, timing.signal);
      }
    } catch (error) {
      this.deps.logger?.warn('Task benchmark arm events could not be read', {
        threadId,
        error: errorMessage(error),
      });
      end = { state: 'failed', failure: 'runtime-error', detail: 'events' };
    }
    if (
      end.state !== 'completed' &&
      !(await this.stop(threadId, input.principalId))
    ) {
      end = { state: 'failed', failure: 'stop-unconfirmed' };
    }
    const observed: TaskBenchmarkReplayObserved = observedFrom(events, turnId);
    try {
      const after = await this.deps.worktrees.inspectSessionWorktree(
        metadata,
        threadId,
      );
      if (after.kind === 'present')
        observed.worktree = {
          committed: after.head.toLowerCase() !== input.run.commit,
          uncommitted: after.dirty,
        };
    } catch {
      // Not read: left out, never guessed.
    }
    await this.endArm(input, index, end, {
      durationMs: Math.max(0, Date.now() - timing.sentAt),
      observed,
    });
  }
}
