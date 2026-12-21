/**
 * Open Factory benchmark interchange for a done Task (#6583, first slice).
 *
 * The Station operator, in person, can turn a done Task into one
 * [Open Factory 0.2.0](https://github.com/warpdotdev/open-factory-spec/blob/b1eb020dfc8de1c475c6bfdc8d2a9b6274370785/SPEC.md)
 * benchmark suite with one task, edit it, read the exact files, then
 * download them. The same Task view can check existing suite and task files
 * without saving or running anything. Nothing here grants execution: running a
 * benchmark, mapping configurations to engines and comparing runs are later
 * work.
 *
 * The starting commit comes only from the Task's own worktree record
 * (`baseCommit`, recorded when Station created the worktree). Station never
 * infers it from a checkout's current `HEAD` or the Task's final commit. A Task
 * without that record exports an unpinned case: it stays inspectable but is
 * not eligible for reproducible replay.
 *
 * These are the shapes the routes answer and the UI renders. Parsing YAML,
 * privacy checks and git reads happen on the server.
 */

/** The Open Factory specification version these files follow. */
export const OPEN_FACTORY_SPEC_VERSION = '0.2.0' as const;
/** The pinned upstream revision of that specification and its schemas. */
export const OPEN_FACTORY_SPEC_REVISION =
  'b1eb020dfc8de1c475c6bfdc8d2a9b6274370785' as const;
/**
 * The catalog entry that offers the Task panel: a graduated Feature Preview,
 * listed (always on) only by Stations that serve these routes.
 */
export const TASK_BENCHMARK_PREVIEW_ID = 'open-factory-benchmarks' as const;

/** Every bound is a refusal, never a silent truncation. */
export const TASK_BENCHMARK_LIMITS = Object.freeze({
  suiteNameChars: 120,
  descriptionChars: 2_000,
  titleChars: 200,
  promptChars: 20_000,
  successCriteriaChars: 8_000,
  tags: 12,
  tagChars: 40,
  slugChars: 64,
  /** One suite file and up to 50 task files. */
  inspectFiles: 51,
  inspectFileBytes: 128 * 1024,
  inspectRequestBytes: 1024 * 1024,
  exportRequestBytes: 64 * 1024,
});

/** A slug Station writes: lowercase words joined by single hyphens. */
export const TASK_BENCHMARK_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * The schema's shorthand starting reference,
 * `<host>:<owner>/<repo>@<40-hex commit>`, copied from
 * `benchmark-task.schema.json` at {@link OPEN_FACTORY_SPEC_REVISION}.
 */
export const OPEN_FACTORY_SHORTHAND_REPO_REF =
  /^[^\s/:@]+:[^\s/:@]+(\/[^\s/:@]+)+@[0-9a-fA-F]{40}$/;

export function isTaskBenchmarkSlug(value: unknown): value is string {
  return typeof value === 'string' && TASK_BENCHMARK_SLUG.test(value);
}

/**
 * A slug suggestion from display text: lowercase ASCII letters and digits,
 * other runs replaced by one hyphen, at most {@link TASK_BENCHMARK_LIMITS}
 * `slugChars`. `fallback` is used when nothing usable remains.
 */
export function taskBenchmarkSlugFrom(text: string, fallback: string): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, TASK_BENCHMARK_LIMITS.slugChars)
    .replace(/-+$/g, '');
  return isTaskBenchmarkSlug(slug) ? slug : fallback;
}

/**
 * Why a case has no verified starting commit:
 * - `no-task-worktree`: the Task ran without a Task-owned worktree.
 * - `worktree-record-unreadable`: the Task worktree record could not be read.
 * - `base-commit-not-recorded`: the record predates `baseCommit`.
 * - `commit-not-found`: the recorded commit is not in the repository.
 * - `remote-not-recognized`: no remote names a hosted repository.
 * - `excluded-by-person`: the person chose to leave it out.
 */
export type TaskBenchmarkUnpinnedReason =
  | 'no-task-worktree'
  | 'worktree-record-unreadable'
  | 'base-commit-not-recorded'
  | 'commit-not-found'
  | 'remote-not-recognized'
  | 'excluded-by-person';

export interface TaskBenchmarkStartingRef {
  /** The shorthand written to the task file. */
  ref: string;
  host: string;
  owner: string;
  repo: string;
  /** Full lowercase commit id. */
  commit: string;
  source: 'task-worktree-record';
  /**
   * Whether a remote-tracking ref of that remote contained the commit as of
   * the repository's last fetch. `no` means a replay may be unable to fetch
   * it; Station does not contact the remote to check.
   */
  seenOnRemote: 'yes' | 'no' | 'unknown';
}

export type TaskBenchmarkStartingPoint =
  | { state: 'pinned'; ref: TaskBenchmarkStartingRef }
  | { state: 'unpinned'; reason: TaskBenchmarkUnpinnedReason };

export type TaskBenchmarkTextField =
  | 'suiteName'
  | 'description'
  | 'title'
  | 'prompt'
  | 'successCriteria'
  | 'tags';

/** A blocked value. The matched text is never echoed back. */
export interface TaskBenchmarkPrivacyFinding {
  field: TaskBenchmarkTextField;
  kind: 'credential' | 'local-path';
}

/** One field problem in an export request. */
export interface TaskBenchmarkFieldIssue {
  field: TaskBenchmarkTextField | 'suiteSlug' | 'taskSlug';
  message: string;
}

/** The editable case. `successCriteria` is always the person's own text. */
export interface TaskBenchmarkCaseFields {
  suiteName: string;
  suiteSlug: string;
  taskSlug: string;
  description: string;
  title: string;
  prompt: string;
  successCriteria: string;
  tags: string[];
}

/** `GET /api/tasks/:taskId/benchmark/open-factory`. */
export interface TaskBenchmarkDraftView {
  taskId: string;
  taskCreatedAt: string;
  spec: {
    version: typeof OPEN_FACTORY_SPEC_VERSION;
    revision: typeof OPEN_FACTORY_SPEC_REVISION;
  };
  /** Suggestions from the Task title and description only. */
  fields: TaskBenchmarkCaseFields;
  /** Suggested fields from which known credential shapes were removed. */
  redactedFields: TaskBenchmarkTextField[];
  /** What would still block export if the suggestion were sent unchanged. */
  findings: TaskBenchmarkPrivacyFinding[];
  startingPoint: TaskBenchmarkStartingPoint;
}

/** `POST /api/tasks/:taskId/benchmark/open-factory/export`. */
export interface TaskBenchmarkExportRequest extends TaskBenchmarkCaseFields {
  taskCreatedAt: string;
  /** Leave the verified starting commit out; the case is then unpinned. */
  includeStartingRef: boolean;
}

export interface TaskBenchmarkFile {
  /** Repository-relative path, `benchmarks/<suite-slug>/…`. */
  path: string;
  /** The exact UTF-8 bytes to save. */
  content: string;
  /** Lowercase hex SHA-256 of `content`. */
  sha256: string;
  bytes: number;
}

export interface TaskBenchmarkExportView {
  files: TaskBenchmarkFile[];
  startingPoint: TaskBenchmarkStartingPoint;
}

/** `POST /api/tasks/:taskId/benchmark/open-factory/inspect`. */
export interface TaskBenchmarkInspectRequest {
  taskCreatedAt: string;
  /** `suite.yaml` and `<task-slug>.yaml` files, by file name or relative path. */
  files: { name: string; content: string }[];
}

export interface TaskBenchmarkIssue {
  /** The file name as sent, or `request`. */
  file: string;
  /** Where in the file, such as `tasks[1]` or `startingRepoRefs[0].ref`. */
  path: string;
  message: string;
}

export interface TaskBenchmarkInspectedTask {
  slug: string;
  title: string;
  prompt: string;
  successCriteria: string;
  tags: string[];
  /** Each starting reference in shorthand form. */
  startingRepoRefs: string[];
  /** Every task with at least one starting reference is pinned. */
  pinned: boolean;
  /** A starting reference names this Task's recorded starting commit. */
  matchesThisTask: boolean;
}

export interface TaskBenchmarkInspectedConfiguration {
  name: string;
  workers: {
    worker: string;
    model?: string;
    harness?: { type: string; model: string };
  }[];
  /** Station never maps a configuration to an engine on its own. */
  mapping: 'required';
}

export interface TaskBenchmarkInspectView {
  valid: boolean;
  suite?: {
    slug: string;
    name: string;
    description?: string;
    target:
      | { kind: 'worker'; worker: string }
      | { kind: 'stage'; stage: string }
      | { kind: 'task' };
    taskSlugs: string[];
    correctnessScorer?: { runner?: string; model?: string };
  };
  tasks: TaskBenchmarkInspectedTask[];
  configurations: TaskBenchmarkInspectedConfiguration[];
  issues: TaskBenchmarkIssue[];
  /** Present when `valid`: what writing the parsed files again would give. */
  roundTrip?: {
    /** Writing and reading back the parsed files gives the same content. */
    stable: boolean;
    /** Input files whose bytes equal Station's own rendering. */
    canonicalFiles: string[];
    /** Station's rendering of the parsed files. */
    files: TaskBenchmarkFile[];
  };
}

export const TASK_BENCHMARK_REFUSAL_CODES = [
  'feature_preview_disabled',
  'task_benchmark_not_permitted',
  'task_benchmark_task_changed',
  'task_benchmark_not_done',
  'task_benchmark_invalid',
  'task_benchmark_privacy',
  'task_benchmark_too_large',
  'task_benchmark_unavailable',
] as const;

export type TaskBenchmarkRefusalCode =
  (typeof TASK_BENCHMARK_REFUSAL_CODES)[number];

export function isTaskBenchmarkRefusalCode(
  value: unknown,
): value is TaskBenchmarkRefusalCode {
  return (
    typeof value === 'string' &&
    (TASK_BENCHMARK_REFUSAL_CODES as readonly string[]).includes(value)
  );
}
