/**
 * #6583: a done Task as an Open Factory 0.2.0 benchmark case, behind the
 * default-off `open-factory-benchmarks` Feature Preview. Personal mode only.
 *
 * - `GET /api/tasks/:taskId/benchmark/open-factory?taskCreatedAt=` answers
 *   the editable suggestion and the Task's verified starting point.
 * - `POST …/benchmark/open-factory/export` answers the exact suite and task
 *   files for the fields the person reviewed.
 * - `POST …/benchmark/open-factory/inspect` checks suite and task files
 *   against the documented subset and answers what Station read.
 *
 * None of them writes anything, starts work or contacts a provider; the
 * export is a rendering the person downloads. Every route selects the preview
 * before feature work and then requires the composition's authority, read per
 * request: the Station operator in person and not an agent
 * (`inPersonPrincipal`), and current read access to this Task incarnation
 * (`authorizeTask`). No Station Control tool names these routes, so the
 * central authority guard also refuses an agent's request. The Task's
 * starting commit is the server's own reading of its worktree record; a
 * request can only leave it out.
 */
import type {
  TaskBenchmarkExportRequest,
  TaskBenchmarkRefusalCode,
} from '@kontourai/station-contracts/task-benchmark';
import {
  TASK_BENCHMARK_LIMITS,
  TASK_BENCHMARK_PREVIEW_ID,
} from '@kontourai/station-contracts/task-benchmark';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { WorktreeSessionMetadata } from '@kontourai/station-contracts/workspace-isolation';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { inspectOpenFactoryBenchmark } from '../../services/benchmarks/open-factory-benchmark.js';
import {
  taskBenchmarkDraft,
  taskBenchmarkExport,
} from '../../services/benchmarks/task-benchmark-case.js';
import { resolveTaskBenchmarkStartingPoint } from '../../services/benchmarks/task-benchmark-source.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';

export interface TaskBenchmarkRouteDeps {
  /** The `open-factory-benchmarks` preview, selected on every request. */
  preview: FeaturePreviewSelector;
  /**
   * The authenticated principal id when the request is the operator in
   * person, not an agent, with a current principal; otherwise undefined.
   */
  inPersonPrincipal(request: Request): string | undefined;
  /** Current read access to this exact Task. Synchronous. */
  authorizeTask(
    request: Request,
    principalId: string,
    task: TaskRecord,
  ): boolean;
  readTask(taskId: string): TaskRecord | null;
  /** The Task-owned worktree record for the Task's current incarnation. */
  readTaskWorktree(task: TaskRecord): WorktreeSessionMetadata | undefined;
  /** This host's paths an exported file must not contain. */
  localRoots(
    task: TaskRecord,
    worktree: WorktreeSessionMetadata | undefined,
  ): string[];
  resolveStartingPoint?: typeof resolveTaskBenchmarkStartingPoint;
  now?: () => Date;
  logger?: { warn(message: string, meta?: Record<string, unknown>): void };
}

const SETTINGS_PATH =
  '/settings?view=feature-previews&highlight=feature-previews' as const;

const REFUSAL_TEXT: Record<TaskBenchmarkRefusalCode, string> = {
  feature_preview_disabled:
    'Enable Open Factory benchmarks in Settings → Advanced → Feature previews.',
  task_benchmark_not_permitted:
    'Only the Station operator, in person, can make a benchmark case from this Task.',
  task_benchmark_task_changed: 'This Task changed. Reopen it.',
  task_benchmark_not_done: 'Only a done Task can become a benchmark case.',
  task_benchmark_invalid: 'Check the highlighted fields.',
  task_benchmark_privacy:
    'Remove credentials and paths on this computer before exporting.',
  task_benchmark_too_large: 'The request is too large.',
  task_benchmark_unavailable: 'Benchmark export is unavailable. Try again.',
};

const STATUS: Record<
  TaskBenchmarkRefusalCode,
  400 | 403 | 404 | 409 | 413 | 422 | 503
> = {
  feature_preview_disabled: 404,
  task_benchmark_not_permitted: 403,
  task_benchmark_task_changed: 409,
  task_benchmark_not_done: 409,
  task_benchmark_invalid: 400,
  task_benchmark_privacy: 422,
  task_benchmark_too_large: 413,
  task_benchmark_unavailable: 503,
};

function refuse(
  c: Context,
  code: TaskBenchmarkRefusalCode,
  extra: Record<string, unknown> = {},
) {
  c.header('Cache-Control', 'private, no-store');
  return c.json(
    {
      success: false,
      code,
      error: REFUSAL_TEXT[code],
      ...(code === 'feature_preview_disabled'
        ? { previewId: TASK_BENCHMARK_PREVIEW_ID, settingsPath: SETTINGS_PATH }
        : {}),
      ...extra,
    },
    STATUS[code],
  );
}

const L = TASK_BENCHMARK_LIMITS;
// Length bounds here only cap the request; field limits answer field issues.
const exportSchema = z
  .object({
    taskCreatedAt: z.string().min(1).max(64),
    suiteName: z.string().max(L.suiteNameChars * 2),
    suiteSlug: z.string().max(L.slugChars * 2),
    taskSlug: z.string().max(L.slugChars * 2),
    description: z.string().max(L.descriptionChars * 2),
    title: z.string().max(L.titleChars * 2),
    prompt: z.string().max(L.promptChars * 2),
    successCriteria: z.string().max(L.successCriteriaChars * 2),
    tags: z.array(z.string().max(L.tagChars * 2)).max(L.tags * 2),
    includeStartingRef: z.boolean(),
  })
  .strict();

const inspectSchema = z
  .object({
    taskCreatedAt: z.string().min(1).max(64),
    files: z
      .array(
        z
          .object({
            name: z.string().min(1).max(200),
            content: z.string(),
          })
          .strict(),
      )
      .min(1)
      .max(L.inspectFiles),
  })
  .strict();

async function readJson(
  c: Context,
  maxBytes: number,
): Promise<
  | { ok: true; value: unknown }
  | { ok: false; code: 'task_benchmark_too_large' | 'task_benchmark_invalid' }
> {
  const body = await readBoundedRequestBody(c.req.raw, maxBytes);
  if (body.status !== 'ok')
    return {
      ok: false,
      code:
        body.status === 'too-large'
          ? 'task_benchmark_too_large'
          : 'task_benchmark_invalid',
    };
  try {
    return { ok: true, value: JSON.parse(body.body) };
  } catch {
    return { ok: false, code: 'task_benchmark_invalid' };
  }
}

export function createTaskBenchmarkRoutes(deps: TaskBenchmarkRouteDeps) {
  const app = new Hono();
  const resolve =
    deps.resolveStartingPoint ?? resolveTaskBenchmarkStartingPoint;
  const now = deps.now ?? (() => new Date());
  const enabled = () =>
    deps.preview.select({ enabled: () => true, disabled: () => false });

  /** The authorized Task, or the refusal to answer. Read again after awaits. */
  const authorize = (
    c: Context,
    taskCreatedAt: string | undefined,
    requireDone: boolean,
  ): { task: TaskRecord } | { refusal: TaskBenchmarkRefusalCode } => {
    if (!enabled()) return { refusal: 'feature_preview_disabled' };
    const principalId = deps.inPersonPrincipal(c.req.raw);
    if (!principalId) return { refusal: 'task_benchmark_not_permitted' };
    let task: TaskRecord | null;
    try {
      task = deps.readTask(c.req.param('taskId') ?? '');
    } catch {
      return { refusal: 'task_benchmark_unavailable' };
    }
    // A missing Task answers like a refused one: no existence oracle.
    if (!task || !deps.authorizeTask(c.req.raw, principalId, task))
      return { refusal: 'task_benchmark_not_permitted' };
    if (!taskCreatedAt || task.createdAt !== taskCreatedAt)
      return { refusal: 'task_benchmark_task_changed' };
    if (requireDone && task.status !== 'done')
      return { refusal: 'task_benchmark_not_done' };
    return { task };
  };

  const startingPointFor = async (task: TaskRecord) => {
    const worktree = deps.readTaskWorktree(task);
    const startingPoint = await resolve({
      worktree,
      recordUnreadable: task.taskWorktreeUnknown === true,
    });
    return { worktree, startingPoint };
  };

  app.get('/:taskId/benchmark/open-factory', async (c) => {
    const first = authorize(c, c.req.query('taskCreatedAt'), true);
    if ('refusal' in first) return refuse(c, first.refusal);
    try {
      const { worktree, startingPoint } = await startingPointFor(first.task);
      const current = authorize(c, first.task.createdAt, true);
      if ('refusal' in current) return refuse(c, current.refusal);
      c.header('Cache-Control', 'private, no-store');
      return c.json({
        success: true,
        data: taskBenchmarkDraft({
          task: current.task,
          startingPoint,
          localRoots: deps.localRoots(current.task, worktree),
        }),
      });
    } catch (error) {
      deps.logger?.warn('Task benchmark draft could not be read', {
        taskId: first.task.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return refuse(c, 'task_benchmark_unavailable');
    }
  });

  app.post('/:taskId/benchmark/open-factory/export', async (c) => {
    if (!enabled()) return refuse(c, 'feature_preview_disabled');
    if (!deps.inPersonPrincipal(c.req.raw))
      return refuse(c, 'task_benchmark_not_permitted');
    const body = await readJson(c, L.exportRequestBytes);
    if (!body.ok) return refuse(c, body.code);
    const parsed = exportSchema.safeParse(body.value);
    if (!parsed.success) return refuse(c, 'task_benchmark_invalid');
    const request: TaskBenchmarkExportRequest = parsed.data;
    const first = authorize(c, request.taskCreatedAt, true);
    if ('refusal' in first) return refuse(c, first.refusal);
    try {
      const { worktree, startingPoint } = await startingPointFor(first.task);
      const current = authorize(c, request.taskCreatedAt, true);
      if ('refusal' in current) return refuse(c, current.refusal);
      const outcome = taskBenchmarkExport({
        request,
        startingPoint,
        localRoots: deps.localRoots(current.task, worktree),
        now: now(),
      });
      if (outcome.kind === 'invalid')
        return refuse(c, 'task_benchmark_invalid', { issues: outcome.issues });
      if (outcome.kind === 'privacy')
        return refuse(c, 'task_benchmark_privacy', {
          findings: outcome.findings,
        });
      c.header('Cache-Control', 'private, no-store');
      return c.json({ success: true, data: outcome.view });
    } catch (error) {
      deps.logger?.warn('Task benchmark export could not be prepared', {
        taskId: first.task.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return refuse(c, 'task_benchmark_unavailable');
    }
  });

  app.post('/:taskId/benchmark/open-factory/inspect', async (c) => {
    if (!enabled()) return refuse(c, 'feature_preview_disabled');
    if (!deps.inPersonPrincipal(c.req.raw))
      return refuse(c, 'task_benchmark_not_permitted');
    const body = await readJson(c, L.inspectRequestBytes);
    if (!body.ok) return refuse(c, body.code);
    const parsed = inspectSchema.safeParse(body.value);
    if (!parsed.success) return refuse(c, 'task_benchmark_invalid');
    if (
      parsed.data.files.some(
        (file) => Buffer.byteLength(file.content, 'utf8') > L.inspectFileBytes,
      )
    )
      return refuse(c, 'task_benchmark_too_large');
    const authorized = authorize(c, parsed.data.taskCreatedAt, false);
    if ('refusal' in authorized) return refuse(c, authorized.refusal);
    try {
      const worktree = deps.readTaskWorktree(authorized.task);
      c.header('Cache-Control', 'private, no-store');
      return c.json({
        success: true,
        data: inspectOpenFactoryBenchmark(parsed.data.files, {
          fallbackSuiteSlug: 'benchmark',
          ...(worktree?.owner?.kind === 'task' && worktree.baseCommit
            ? { thisTaskCommit: worktree.baseCommit }
            : {}),
        }),
      });
    } catch (error) {
      deps.logger?.warn('Task benchmark files could not be inspected', {
        taskId: authorized.task.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return refuse(c, 'task_benchmark_unavailable');
    }
  });

  return app;
}
