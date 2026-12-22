/**
 * Replaying a done Task's Open Factory benchmark case on several local
 * models and comparing the runs (#6583, second slice).
 *
 * Behind its own default-off Feature Preview, `open-factory-benchmark-runs`,
 * which needs `open-factory-benchmarks` on as well. Only the Station operator
 * in person, with current access to this exact Task incarnation, can plan,
 * start, stop or judge a run. The case is the suite and task files the
 * operator sends, read with the first slice's codec; nothing else about the
 * Task reaches a run.
 *
 * What a run is, narrowly:
 * - The suite targets the whole task (`scopeMode: task`) and has exactly one
 *   task, pinned by one starting reference to this Task's own recorded
 *   starting commit. Anything Station cannot honour is refused, never
 *   dropped: other targets, more tasks, a correctness scorer, extension
 *   fields other than Station's own export provenance, worker overrides
 *   naming credentials, several workers in one configuration.
 * - Each arm is an explicit mapping the operator chose: a suite
 *   configuration (or, when the suite declares none, a label) to one local
 *   engine and model with an approval mode. The UI suggests available models. The operator reviews each mapping.
 * - Each arm runs in a fresh worktree Station creates for that arm's own
 *   chat at the exact starting commit, from the local repository with no
 *   fetch, and checks that worktree's receipt before starting the next arm.
 *   The Task's own checkout is never used.
 * - The arm's chat receives the task prompt and nothing else: no success
 *   criteria, no Project brief or memory, no Agent and no Task context.
 * - Station runs no suite commands and no model grader. A person's verdict
 *   is recorded as a person's verdict, never as a model score, and a figure
 *   an engine did not report is shown as not reported, never as zero.
 */
import type { TaskBenchmarkIssue } from './task-benchmark.js';

/** The Feature Preview that offers replay routes and controls. */
export const TASK_BENCHMARK_REPLAY_PREVIEW_ID =
  'open-factory-benchmark-runs' as const;

/** Every bound is a refusal, never a silent truncation. */
export const TASK_BENCHMARK_REPLAY_LIMITS = Object.freeze({
  minArms: 2,
  maxArms: 4,
  labelChars: 80,
  engineChars: 80,
  modelChars: 200,
  verdictNoteChars: 2_000,
  /** Runs kept per Task incarnation; the oldest finished run goes first. */
  runsPerTask: 20,
  planRequestBytes: 1024 * 1024,
  /** How long one arm's turn may run before Station stops it. */
  armTimeoutMs: 60 * 60 * 1000,
});

/**
 * - `ask`: the engine asks before edits and commands; answer in the arm's
 *   chat. Time waiting for you counts in the arm's wall time.
 * - `auto`: the engine approves routine actions itself, confined to the
 *   arm's own worktree. Full host access is never granted to an arm.
 */
export type TaskBenchmarkReplayApprovalMode = 'ask' | 'auto';

export const TASK_BENCHMARK_REPLAY_APPROVAL_MODES = [
  'ask',
  'auto',
] as const satisfies readonly TaskBenchmarkReplayApprovalMode[];

export interface TaskBenchmarkReplayArmRequest {
  /** A suite configuration name; required exactly when the suite has any. */
  configuration?: string;
  /**
   * The arm's name, unique in the run. Required when the suite declares no
   * configurations; otherwise it defaults to the configuration's name. A
   * configuration with no worker overrides (an exported case's `baseline`)
   * may back several arms, one per chosen model, each with its own label;
   * one that names its own worker model maps to one arm.
   */
  label?: string;
  engine: string;
  model: string;
  approvalMode: TaskBenchmarkReplayApprovalMode;
}

/** `POST …/benchmark/open-factory/replay/plan`. Nothing starts. */
export interface TaskBenchmarkReplayPlanRequest {
  taskCreatedAt: string;
  files: { name: string; content: string }[];
  arms: TaskBenchmarkReplayArmRequest[];
}

/** `POST …/benchmark/open-factory/replay/runs`. */
export interface TaskBenchmarkReplayStartRequest
  extends TaskBenchmarkReplayPlanRequest {
  /** The plan the operator reviewed; any change since is refused. */
  planDigest: string;
  confirm: {
    scope: true;
    isolation: true;
    cost: true;
    /** Required when the plan says the Task's own work is visible in Git. */
    visibleHistory?: true;
  };
}

/** One engine this Station can run an arm on, as read now. */
export interface TaskBenchmarkReplayEngineOption {
  engine: string;
  models: { id: string; name: string }[];
  /** Present when the engine cannot run an arm; it is never offered. */
  unavailable?:
    | 'prerequisites'
    | 'unsupported-engine'
    | 'approval-mode-unsupported'
    | 'no-models';
}

/** `GET …/benchmark/open-factory/replay/engines`. */
export interface TaskBenchmarkReplayEnginesView {
  engines: TaskBenchmarkReplayEngineOption[];
}

/** What the file says about a configuration's worker, for comparison. */
export interface TaskBenchmarkReplayDeclaredWorker {
  worker: string;
  model?: string;
  harness?: { type: string; model: string };
}

/**
 * - `declared-model-differs`: the chosen model is not the one the suite
 *   configuration names. Station records both and never treats them as one.
 */
export type TaskBenchmarkReplayArmWarning = 'declared-model-differs';

export interface TaskBenchmarkReplayPlannedArm {
  index: number;
  label: string;
  configuration?: string;
  declared?: TaskBenchmarkReplayDeclaredWorker;
  engine: string;
  model: string;
  approvalMode: TaskBenchmarkReplayApprovalMode;
  warnings: TaskBenchmarkReplayArmWarning[];
}

/**
 * - `engine-user-settings`: an engine may read its own settings and
 *   instructions from this computer's home folder; Station does not control
 *   them, so they are part of every arm's environment.
 * - `task-history-visible`: arms share the repository's Git history, and a
 *   local branch, remote-tracking branch or tag holds commits made after the
 *   starting commit (such as this Task's own branch). An agent that looks for
 *   them can find them. Starting needs `confirm.visibleHistory`.
 * - `starting-ref-not-seen-on-remote`: the commit is local only; the case
 *   may not replay on another computer.
 */
export type TaskBenchmarkReplayPlanWarning =
  | 'engine-user-settings'
  | 'task-history-visible'
  | 'starting-ref-not-seen-on-remote';

export interface TaskBenchmarkReplayPlanView {
  /** Binds the reviewed files, arms, Task incarnation and starting commit. */
  planDigest: string;
  case: {
    suiteSlug: string;
    suiteName: string;
    taskSlug: string;
    title: string;
    startingRef: string;
    commit: string;
    /** SHA-256 of Station's rendering of the parsed files. */
    inputDigest: string;
    /** SHA-256 of the exact prompt each arm receives. */
    promptSha256: string;
    /** Exact text for the operator to review, omitted from the run record. */
    prompt: string;
    promptChars: number;
  };
  arms: TaskBenchmarkReplayPlannedArm[];
  isolation: {
    /** A new worktree for each arm's own chat, never the Task's. */
    workspace: 'fresh-worktree-per-arm';
    fetch: 'never';
    /** Full host access is never granted. */
    hostAccess: 'never';
  };
  cost: {
    /** Station has no price for a run before it happens. */
    estimate: 'unavailable';
    /** Each arm is its own chat and bills separately. */
    chats: number;
  };
  warnings: TaskBenchmarkReplayPlanWarning[];
}

export type TaskBenchmarkReplayArmState =
  | 'queued'
  | 'preparing'
  | 'running'
  | 'completed'
  | 'failed'
  | 'timed-out'
  | 'canceled'
  | 'not-started'
  | 'interrupted';

/**
 * Why an arm did not complete:
 * - `workspace-refused`: Station would not create the worktree (for example
 *   the commit is missing locally, or the path is taken).
 * - `unsafe-checkout`: the repository's own configuration names a program
 *   checking files out would run.
 * - `isolation-mismatch`: the worktree or the started chat did not match
 *   the receipt Station requires (wrong commit, changed files, another
 *   folder, another engine).
 * - `engine-start-failed`, `turn-failed`, `runtime-error`: the engine.
 * - `authority-withdrawn`: a preview was turned off, the Task changed or
 *   the operator lost access while the run was under way.
 * - `stopped-after-earlier-failure`: an earlier arm's receipt failed, so
 *   later arms were not started.
 * - `station-restarted`: Station stopped while the arm was under way.
 */
export type TaskBenchmarkReplayFailureCode =
  | 'workspace-refused'
  | 'unsafe-checkout'
  | 'isolation-mismatch'
  | 'engine-start-failed'
  | 'turn-failed'
  | 'stop-unconfirmed'
  | 'runtime-error'
  | 'authority-withdrawn'
  | 'stopped-after-earlier-failure'
  | 'station-restarted';

export interface TaskBenchmarkReplayHumanVerdict {
  verdict: 'meets' | 'does-not-meet';
  note?: string;
  /** The person who recorded it. Never a model score. */
  by: string;
  at: string;
}

/** What Station observed for an arm. Absent fields were not reported. */
export interface TaskBenchmarkReplayObserved {
  /** The model a turn reported it ran, when the engine says. */
  reportedModel?: string;
  /** Provider-reported cost in USD; absent means not reported, not zero. */
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** Read from the arm's worktree after its turn. */
  worktree?: {
    /** The branch gained commits past the starting commit. */
    committed: boolean;
    /** Uncommitted or untracked changes remain. */
    uncommitted: boolean;
  };
}

export interface TaskBenchmarkReplayArmRecord
  extends Omit<TaskBenchmarkReplayPlannedArm, 'warnings'> {
  warnings: TaskBenchmarkReplayArmWarning[];
  state: TaskBenchmarkReplayArmState;
  failure?: { code: TaskBenchmarkReplayFailureCode; detail?: string };
  /** The arm's chat, which the operator can open. */
  sessionId?: string;
  /** The checked receipt of the arm's worktree. */
  workspace?: { branch: string; baseCommit: string; verifiedHead: string };
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  observed?: TaskBenchmarkReplayObserved;
  humanVerdict?: TaskBenchmarkReplayHumanVerdict;
}

export interface TaskBenchmarkReplayRunRecord {
  runId: string;
  taskId: string;
  taskCreatedAt: string;
  startedBy: string;
  createdAt: string;
  updatedAt: string;
  state: 'running' | 'finished' | 'canceled';
  planDigest: string;
  inputDigest: string;
  promptSha256: string;
  suiteSlug: string;
  taskSlug: string;
  title: string;
  startingRef: string;
  commit: string;
  planWarnings: TaskBenchmarkReplayPlanWarning[];
  /** No model grader runs in this preview. */
  grader: { kind: 'none' };
  /** Station runs no suite commands. */
  checks: { state: 'not-run' };
  arms: TaskBenchmarkReplayArmRecord[];
}

/**
 * - `task-changed`: the Task is no longer done.
 * - `starting-commit-changed`: the Task's recorded starting commit is not
 *   the one this run used.
 * - `reported-model-differs`: an arm's engine reported a model other than
 *   the one chosen.
 * - `incomplete`: not every arm completed, so the comparison is partial.
 */
export type TaskBenchmarkReplayRunWarning =
  | 'task-changed'
  | 'starting-commit-changed'
  | 'reported-model-differs'
  | 'incomplete';

export interface TaskBenchmarkReplayRunView
  extends TaskBenchmarkReplayRunRecord {
  warnings: TaskBenchmarkReplayRunWarning[];
}

/** `GET …/benchmark/open-factory/replay/runs`. Newest first. */
export interface TaskBenchmarkReplayRunsView {
  runs: TaskBenchmarkReplayRunView[];
  /** Runs could not be read; never shown as "no runs". */
  unreadable?: true;
}

/** `POST …/runs/:runId/arms/:index/verdict`. */
export interface TaskBenchmarkReplayVerdictRequest {
  taskCreatedAt: string;
  /** `null` clears the verdict. */
  verdict: 'meets' | 'does-not-meet' | null;
  note?: string;
}

/** A plan refusal names each problem; matched secrets are never echoed. */
export interface TaskBenchmarkReplayPlanIssue extends TaskBenchmarkIssue {}

export const TASK_BENCHMARK_REPLAY_REFUSAL_CODES = [
  'feature_preview_disabled',
  'task_benchmark_not_permitted',
  'task_benchmark_task_changed',
  'task_benchmark_not_done',
  'task_benchmark_invalid',
  'task_benchmark_too_large',
  'task_benchmark_unavailable',
  'task_benchmark_replay_unsupported',
  'task_benchmark_replay_unpinned',
  'task_benchmark_replay_mapping',
  'task_benchmark_replay_inputs_changed',
  'task_benchmark_replay_unconfirmed',
  'task_benchmark_replay_busy',
  'task_benchmark_replay_not_found',
] as const;

export type TaskBenchmarkReplayRefusalCode =
  (typeof TASK_BENCHMARK_REPLAY_REFUSAL_CODES)[number];

export function isTaskBenchmarkReplayRefusalCode(
  value: unknown,
): value is TaskBenchmarkReplayRefusalCode {
  return (
    typeof value === 'string' &&
    (TASK_BENCHMARK_REPLAY_REFUSAL_CODES as readonly string[]).includes(value)
  );
}

/** The run warnings a reader derives; pure over the record and Task facts. */
export function taskBenchmarkReplayRunWarnings(
  run: TaskBenchmarkReplayRunRecord,
  current: { taskDone: boolean; startingCommit: string | undefined },
): TaskBenchmarkReplayRunWarning[] {
  const warnings: TaskBenchmarkReplayRunWarning[] = [];
  if (!current.taskDone) warnings.push('task-changed');
  if (current.startingCommit !== run.commit)
    warnings.push('starting-commit-changed');
  if (
    run.arms.some(
      (arm) =>
        arm.observed?.reportedModel !== undefined &&
        arm.observed.reportedModel !== arm.model,
    )
  )
    warnings.push('reported-model-differs');
  if (run.arms.some((arm) => arm.state !== 'completed'))
    warnings.push('incomplete');
  return warnings;
}
