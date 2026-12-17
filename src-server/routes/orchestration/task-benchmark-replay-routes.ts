/**
 * #6583, second slice: replay a done Task's Open Factory benchmark case on
 * several local models and compare the runs. Personal mode only, behind the
 * default-off `open-factory-benchmark-runs` Feature Preview, which needs
 * `open-factory-benchmarks` on too.
 *
 * - `GET  …/replay/engines` the engines and models an arm can use now.
 * - `POST …/replay/plan` what a run would do. Nothing starts.
 * - `POST …/replay/runs` starts the reviewed plan, refused when anything it
 *   was computed from changed or a confirmation is missing.
 * - `GET  …/replay/runs` this Task incarnation's runs, with stale and
 *   identity warnings derived now.
 * - `POST …/replay/runs/:runId/cancel` stops a run under way.
 * - `POST …/replay/runs/:runId/arms/:index/verdict` records the operator's
 *   own verdict on an arm, kept apart from any model score.
 *
 * Every route selects both previews before feature work, then requires the
 * composition's authority, read per request: the Station operator in person
 * and not an agent (`inPersonPrincipal`), and current access to this exact
 * Task incarnation at the level that may dispatch it (`authorizeTask`). No
 * Station Control tool names these routes. The case's starting commit is
 * the server's own reading of the Task's worktree record; a file can only
 * match it.
 */
import { randomUUID } from 'node:crypto';
import {
  TASK_BENCHMARK_LIMITS,
  TASK_BENCHMARK_PREVIEW_ID,
} from '@kontourai/station-contracts/task-benchmark';
import {
  TASK_BENCHMARK_REPLAY_APPROVAL_MODES,
  TASK_BENCHMARK_REPLAY_LIMITS,
  TASK_BENCHMARK_REPLAY_PREVIEW_ID,
  type TaskBenchmarkReplayEngineOption,
  type TaskBenchmarkReplayRefusalCode,
  type TaskBenchmarkReplayRunRecord,
  type TaskBenchmarkReplayRunView,
  taskBenchmarkReplayRunWarnings,
} from '@kontourai/station-contracts/task-benchmark-replay';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { WorktreeSessionMetadata } from '@kontourai/station-contracts/workspace-isolation';
import { containsKnownCredential } from '@kontourai/station-shared/redaction';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { planTaskBenchmarkReplay } from '../../services/benchmarks/task-benchmark-replay-plan.js';
import type { TaskBenchmarkReplayRunner } from '../../services/benchmarks/task-benchmark-replay-runner.js';
import type { TaskBenchmarkReplayStore } from '../../services/benchmarks/task-benchmark-replay-store.js';
import { resolveTaskBenchmarkStartingPoint } from '../../services/benchmarks/task-benchmark-source.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { execGit } from '../../utils/git-exec.js';
import { safeHomeDirectory } from '../../utils/paths.js';

export interface TaskBenchmarkReplayRouteDeps {
  /** `open-factory-benchmarks`, selected on every request. */
  casePreview: FeaturePreviewSelector;
  /** `open-factory-benchmark-runs`, selected on every request. */
  runPreview: FeaturePreviewSelector;
  /** The operator's principal id when the request is them in person. */
  inPersonPrincipal(request: Request): string | undefined;
  /** Current access to this exact Task at the level that may dispatch it. */
  authorizeTask(
    request: Request,
    principalId: string,
    task: TaskRecord,
  ): boolean;
  /** The same access without a request, for a run under way. */
  principalMayRun(principalId: string, task: TaskRecord): boolean;
  readTask(taskId: string): TaskRecord | null;
  readTaskWorktree(task: TaskRecord): WorktreeSessionMetadata | undefined;
  /** The Task's Project slug and folder on this Station, if local. */
  readProject(
    task: TaskRecord,
  ): { slug: string; directory: string } | undefined;
  listEngines(): Promise<TaskBenchmarkReplayEngineOption[]>;
  store: TaskBenchmarkReplayStore;
  runner: TaskBenchmarkReplayRunner;
  resolveStartingPoint?: typeof resolveTaskBenchmarkStartingPoint;
  /** Whether commits after `commit` are reachable in the repository. */
  historyVisible?: (repoPath: string, commit: string) => Promise<boolean>;
  now?: () => Date;
  logger?: { warn(message: string, meta?: Record<string, unknown>): void };
}

const SETTINGS_PATH =
  '/settings?view=feature-previews&highlight=feature-previews' as const;

const REFUSAL_TEXT: Record<TaskBenchmarkReplayRefusalCode, string> = {
  feature_preview_disabled:
    'Enable Open Factory benchmarks and Open Factory benchmark runs in Settings → Advanced → Feature previews.',
  task_benchmark_not_permitted:
    'Only the Station operator, in person, with access to run this Task, can run its benchmark.',
  task_benchmark_task_changed: 'This Task changed. Reopen it.',
  task_benchmark_not_done: 'Only a done Task’s benchmark can run.',
  task_benchmark_invalid: 'Check the benchmark files and choices.',
  task_benchmark_too_large: 'The request is too large.',
  task_benchmark_unavailable: 'Benchmark runs are unavailable. Try again.',
  task_benchmark_replay_unsupported:
    'Station can’t run this case as written. Nothing was changed or started.',
  task_benchmark_replay_unpinned:
    'Only a case pinned to this Task’s recorded starting commit can run.',
  task_benchmark_replay_mapping:
    'Check each arm’s engine, model and approvals.',
  task_benchmark_replay_inputs_changed:
    'Something changed since you reviewed the plan. Review it again.',
  task_benchmark_replay_unconfirmed:
    'Confirm the scope, isolation and possible cost first.',
  task_benchmark_replay_busy:
    'A run of this benchmark is already under way. Wait for it or stop it.',
  task_benchmark_replay_not_found: 'That run isn’t on this Task.',
};

const STATUS: Record<
  TaskBenchmarkReplayRefusalCode,
  400 | 403 | 404 | 409 | 413 | 422 | 503
> = {
  feature_preview_disabled: 404,
  task_benchmark_not_permitted: 403,
  task_benchmark_task_changed: 409,
  task_benchmark_not_done: 409,
  task_benchmark_invalid: 400,
  task_benchmark_too_large: 413,
  task_benchmark_unavailable: 503,
  task_benchmark_replay_unsupported: 422,
  task_benchmark_replay_unpinned: 422,
  task_benchmark_replay_mapping: 422,
  task_benchmark_replay_inputs_changed: 409,
  task_benchmark_replay_unconfirmed: 400,
  task_benchmark_replay_busy: 409,
  task_benchmark_replay_not_found: 404,
};

function refuse(
  c: Context,
  code: TaskBenchmarkReplayRefusalCode,
  extra: Record<string, unknown> = {},
) {
  c.header('Cache-Control', 'private, no-store');
  return c.json(
    {
      success: false,
      code,
      error: REFUSAL_TEXT[code],
      ...(code === 'feature_preview_disabled'
        ? {
            previewIds: [
              TASK_BENCHMARK_PREVIEW_ID,
              TASK_BENCHMARK_REPLAY_PREVIEW_ID,
            ],
            settingsPath: SETTINGS_PATH,
          }
        : {}),
      ...extra,
    },
    STATUS[code],
  );
}

function ok(c: Context, data: unknown, status: 200 | 202 = 200) {
  c.header('Cache-Control', 'private, no-store');
  return c.json({ success: true, data }, status);
}

const R = TASK_BENCHMARK_REPLAY_LIMITS;
const fileSchema = z
  .object({ name: z.string().min(1).max(200), content: z.string() })
  .strict();
const armSchema = z
  .object({
    configuration: z.string().min(1).max(200).optional(),
    label: z
      .string()
      .max(R.labelChars * 2)
      .optional(),
    engine: z.string().min(1).max(R.engineChars),
    model: z.string().min(1).max(R.modelChars),
    approvalMode: z.enum(
      TASK_BENCHMARK_REPLAY_APPROVAL_MODES as unknown as ['ask', 'auto'],
    ),
  })
  .strict();
const planShape = {
  taskCreatedAt: z.string().min(1).max(64),
  files: z.array(fileSchema).min(1).max(TASK_BENCHMARK_LIMITS.inspectFiles),
  arms: z.array(armSchema).max(R.maxArms * 2),
};
const planSchema = z.object(planShape).strict();
const startSchema = z
  .object({
    ...planShape,
    planDigest: z.string().regex(/^[0-9a-f]{64}$/),
    confirm: z
      .object({
        scope: z.boolean(),
        isolation: z.boolean(),
        cost: z.boolean(),
        visibleHistory: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();
const incarnationSchema = z
  .object({ taskCreatedAt: z.string().min(1).max(64) })
  .strict();
const verdictSchema = z
  .object({
    taskCreatedAt: z.string().min(1).max(64),
    verdict: z.enum(['meets', 'does-not-meet']).nullable(),
    note: z.string().max(R.verdictNoteChars).optional(),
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

/**
 * Commits after `commit` reachable from any local ref. Fails toward saying
 * they are visible: an unreadable answer is never "hidden".
 */
async function defaultHistoryVisible(
  repoPath: string,
  commit: string,
): Promise<boolean> {
  try {
    const { stdout } = await execGit(
      [
        'for-each-ref',
        '--format=%(objectname)',
        `--contains=${commit}`,
        'refs/heads/',
        'refs/remotes/',
        'refs/tags/',
      ],
      { cwd: repoPath, timeout: 5_000 },
    );
    return stdout
      .split('\n')
      .map((line) => line.trim().toLowerCase())
      .some((tip) => tip && tip !== commit);
  } catch {
    return true;
  }
}

const ACTIVE_ARM = new Set(['queued', 'preparing', 'running']);

export function createTaskBenchmarkReplayRoutes(
  deps: TaskBenchmarkReplayRouteDeps,
) {
  const app = new Hono();
  const resolve =
    deps.resolveStartingPoint ?? resolveTaskBenchmarkStartingPoint;
  const historyVisible = deps.historyVisible ?? defaultHistoryVisible;
  const now = deps.now ?? (() => new Date());
  const enabled = () =>
    deps.casePreview.select({ enabled: () => true, disabled: () => false }) &&
    deps.runPreview.select({ enabled: () => true, disabled: () => false });

  /** The authorized Task, or the refusal. Called again after every await. */
  const authorize = (
    c: Context,
    taskCreatedAt: string | undefined,
    requireDone: boolean,
    stopping = false,
  ):
    | { task: TaskRecord; principalId: string }
    | { refusal: TaskBenchmarkReplayRefusalCode } => {
    if (!stopping && !enabled()) return { refusal: 'feature_preview_disabled' };
    const principalId = deps.inPersonPrincipal(c.req.raw);
    if (!principalId) return { refusal: 'task_benchmark_not_permitted' };
    let task: TaskRecord | null;
    try {
      task = deps.readTask(c.req.param('taskId') ?? '');
    } catch {
      return { refusal: 'task_benchmark_unavailable' };
    }
    if (!task || !deps.authorizeTask(c.req.raw, principalId, task))
      return { refusal: 'task_benchmark_not_permitted' };
    if (!taskCreatedAt || task.createdAt !== taskCreatedAt)
      return { refusal: 'task_benchmark_task_changed' };
    if (requireDone && task.status !== 'done')
      return { refusal: 'task_benchmark_not_done' };
    return { task, principalId };
  };

  /** Preview and in-person checks before a body is read. */
  const precheck = (c: Context, stopping = false) => {
    if (!stopping && !enabled()) return refuse(c, 'feature_preview_disabled');
    if (!deps.inPersonPrincipal(c.req.raw))
      return refuse(c, 'task_benchmark_not_permitted');
    return undefined;
  };

  const plan = async (task: TaskRecord, body: z.infer<typeof planSchema>) => {
    if (
      body.files.some(
        (file) =>
          Buffer.byteLength(file.content, 'utf8') >
          TASK_BENCHMARK_LIMITS.inspectFileBytes,
      )
    )
      return { tooLarge: true as const };
    const worktree = deps.readTaskWorktree(task);
    const startingPoint = await resolve({
      worktree,
      recordUnreadable: task.taskWorktreeUnknown === true,
    });
    const engines = await deps.listEngines();
    const visible =
      startingPoint.state === 'pinned' && worktree
        ? await historyVisible(worktree.repoPath, startingPoint.ref.commit)
        : false;
    return {
      worktree,
      outcome: planTaskBenchmarkReplay({
        task,
        files: body.files,
        arms: body.arms,
        startingPoint,
        engines,
        historyVisible: visible,
        localRoots: [
          safeHomeDirectory(),
          deps.readProject(task)?.directory,
          worktree?.path,
          worktree?.repoPath,
        ].filter((root): root is string => Boolean(root)),
      }),
    };
  };

  const view = async (
    task: TaskRecord,
    runs: TaskBenchmarkReplayRunRecord[],
  ): Promise<TaskBenchmarkReplayRunView[]> => {
    let startingCommit: string | undefined;
    try {
      const point = await resolve({
        worktree: deps.readTaskWorktree(task),
        recordUnreadable: task.taskWorktreeUnknown === true,
      });
      startingCommit = point.state === 'pinned' ? point.ref.commit : undefined;
    } catch {
      startingCommit = undefined;
    }
    return [...runs].reverse().map((run) => ({
      ...run,
      warnings: taskBenchmarkReplayRunWarnings(run, {
        taskDone: task.status === 'done',
        startingCommit,
      }),
    }));
  };

  app.get('/:taskId/benchmark/open-factory/replay/engines', async (c) => {
    const first = authorize(c, c.req.query('taskCreatedAt'), true);
    if ('refusal' in first) return refuse(c, first.refusal);
    try {
      const engines = await deps.listEngines();
      const current = authorize(c, first.task.createdAt, true);
      if ('refusal' in current) return refuse(c, current.refusal);
      return ok(c, { engines });
    } catch (error) {
      deps.logger?.warn('Task benchmark engines could not be read', {
        taskId: first.task.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return refuse(c, 'task_benchmark_unavailable');
    }
  });

  app.post('/:taskId/benchmark/open-factory/replay/plan', async (c) => {
    const early = precheck(c);
    if (early) return early;
    const body = await readJson(c, R.planRequestBytes);
    if (!body.ok) return refuse(c, body.code);
    const parsed = planSchema.safeParse(body.value);
    if (!parsed.success) return refuse(c, 'task_benchmark_invalid');
    const first = authorize(c, parsed.data.taskCreatedAt, true);
    if ('refusal' in first) return refuse(c, first.refusal);
    try {
      const result = await plan(first.task, parsed.data);
      const current = authorize(c, parsed.data.taskCreatedAt, true);
      if ('refusal' in current) return refuse(c, current.refusal);
      if ('tooLarge' in result) return refuse(c, 'task_benchmark_too_large');
      if (result.outcome.kind === 'refused')
        return refuse(c, result.outcome.code, {
          issues: result.outcome.issues,
        });
      return ok(c, result.outcome.view);
    } catch (error) {
      deps.logger?.warn('Task benchmark run could not be planned', {
        taskId: first.task.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return refuse(c, 'task_benchmark_unavailable');
    }
  });

  app.post('/:taskId/benchmark/open-factory/replay/runs', async (c) => {
    const early = precheck(c);
    if (early) return early;
    const body = await readJson(c, R.planRequestBytes);
    if (!body.ok) return refuse(c, body.code);
    const parsed = startSchema.safeParse(body.value);
    if (!parsed.success) return refuse(c, 'task_benchmark_invalid');
    const first = authorize(c, parsed.data.taskCreatedAt, true);
    if ('refusal' in first) return refuse(c, first.refusal);
    let runId: string | undefined;
    try {
      const { planDigest, confirm, ...request } = parsed.data;
      const result = await plan(first.task, request);
      if ('tooLarge' in result) return refuse(c, 'task_benchmark_too_large');
      const outcome = result.outcome;
      if (outcome.kind === 'refused')
        return refuse(c, outcome.code, { issues: outcome.issues });
      if (outcome.view.planDigest !== planDigest)
        return refuse(c, 'task_benchmark_replay_inputs_changed');
      if (
        !confirm.scope ||
        !confirm.isolation ||
        !confirm.cost ||
        (outcome.view.warnings.includes('task-history-visible') &&
          confirm.visibleHistory !== true)
      )
        return refuse(c, 'task_benchmark_replay_unconfirmed');
      const current = authorize(c, parsed.data.taskCreatedAt, true);
      if ('refusal' in current) return refuse(c, current.refusal);
      const { task, principalId } = current;
      const worktree = result.worktree;
      const project = deps.readProject(task);
      if (worktree?.owner?.kind !== 'task' || !project)
        return refuse(c, 'task_benchmark_replay_unpinned');
      const at = now().toISOString();
      const id = randomUUID();
      runId = id;
      const record: TaskBenchmarkReplayRunRecord = {
        runId: id,
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        startedBy: principalId,
        createdAt: at,
        updatedAt: at,
        state: 'running',
        planDigest,
        inputDigest: outcome.view.case.inputDigest,
        promptSha256: outcome.view.case.promptSha256,
        suiteSlug: outcome.view.case.suiteSlug,
        taskSlug: outcome.view.case.taskSlug,
        title: outcome.view.case.title,
        startingRef: outcome.view.case.startingRef,
        commit: outcome.view.case.commit,
        planWarnings: outcome.view.warnings,
        grader: { kind: 'none' },
        checks: { state: 'not-run' },
        arms: outcome.view.arms.map((arm) => ({ ...arm, state: 'queued' })),
      };
      await deps.store.settleOrphans(() => deps.runner.liveRunIds(), now());
      const added = await deps.store.add(record);
      if (added !== 'added') return refuse(c, 'task_benchmark_replay_busy');
      const commit = record.commit;
      const stillAuthorized = () => {
        if (!enabled()) return false;
        let latest: TaskRecord | null;
        try {
          latest = deps.readTask(task.id);
          if (
            !latest ||
            latest.createdAt !== task.createdAt ||
            latest.status !== 'done' ||
            !deps.principalMayRun(principalId, latest)
          )
            return false;
          const latestWorktree = deps.readTaskWorktree(latest);
          return (
            latestWorktree?.owner?.kind === 'task' &&
            latestWorktree.baseCommit?.toLowerCase() === commit &&
            latestWorktree.repoPath === worktree.repoPath &&
            latestWorktree.path === worktree.path &&
            latest.projectId === task.projectId &&
            deps.readProject(latest)?.directory === project.directory
          );
        } catch {
          return false;
        }
      };
      void deps.runner
        .run({
          run: record,
          prompt: outcome.prompt,
          principalId,
          projectSlug: project.slug,
          projectDirectory: project.directory,
          repoPath: worktree.repoPath,
          taskWorktreePath: worktree.path,
          stillAuthorized,
        })
        .catch((error: unknown) => {
          deps.logger?.warn('Task benchmark run ended unexpectedly', {
            runId: id,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      const [runView] = await view(task, [record]);
      const final = authorize(c, task.createdAt, true);
      return 'refusal' in final
        ? refuse(c, final.refusal)
        : ok(c, runView, 202);
    } catch (error) {
      deps.logger?.warn('Task benchmark run could not start', {
        taskId: first.task.id,
        ...(runId ? { runId } : {}),
        error: error instanceof Error ? error.message : String(error),
      });
      return refuse(c, 'task_benchmark_unavailable');
    }
  });

  app.get('/:taskId/benchmark/open-factory/replay/runs', async (c) => {
    const first = authorize(c, c.req.query('taskCreatedAt'), false);
    if ('refusal' in first) return refuse(c, first.refusal);
    try {
      await deps.store.settleOrphans(() => deps.runner.liveRunIds(), now());
      const listed = deps.store.list(first.task.id, first.task.createdAt);
      const current = authorize(c, first.task.createdAt, false);
      if ('refusal' in current) return refuse(c, current.refusal);
      if (listed.state === 'unreadable')
        return ok(c, { runs: [], unreadable: true });
      const runs = await view(current.task, listed.runs);
      const final = authorize(c, first.task.createdAt, false);
      return 'refusal' in final ? refuse(c, final.refusal) : ok(c, { runs });
    } catch (error) {
      deps.logger?.warn('Task benchmark runs could not be read', {
        taskId: first.task.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return refuse(c, 'task_benchmark_unavailable');
    }
  });

  app.post(
    '/:taskId/benchmark/open-factory/replay/runs/:runId/cancel',
    async (c) => {
      const early = precheck(c, true);
      if (early) return early;
      const body = await readJson(c, 4 * 1024);
      if (!body.ok) return refuse(c, body.code);
      const parsed = incarnationSchema.safeParse(body.value);
      if (!parsed.success) return refuse(c, 'task_benchmark_invalid');
      const first = authorize(c, parsed.data.taskCreatedAt, false, true);
      if ('refusal' in first) return refuse(c, first.refusal);
      const runId = c.req.param('runId') ?? '';
      try {
        const run = deps.store.read(first.task.id, first.task.createdAt, runId);
        if (!run) return refuse(c, 'task_benchmark_replay_not_found');
        if (!deps.runner.cancel(runId))
          await deps.store.settleOrphans(() => deps.runner.liveRunIds(), now());
        const latest = deps.store.read(
          first.task.id,
          first.task.createdAt,
          runId,
        );
        const [runView] = await view(first.task, latest ? [latest] : [run]);
        const final = authorize(c, first.task.createdAt, false, true);
        return 'refusal' in final ? refuse(c, final.refusal) : ok(c, runView);
      } catch (error) {
        deps.logger?.warn('Task benchmark run could not be stopped', {
          taskId: first.task.id,
          runId,
          error: error instanceof Error ? error.message : String(error),
        });
        return refuse(c, 'task_benchmark_unavailable');
      }
    },
  );

  app.post(
    '/:taskId/benchmark/open-factory/replay/runs/:runId/arms/:index/verdict',
    async (c) => {
      const early = precheck(c);
      if (early) return early;
      const body = await readJson(c, 16 * 1024);
      if (!body.ok) return refuse(c, body.code);
      const parsed = verdictSchema.safeParse(body.value);
      if (!parsed.success) return refuse(c, 'task_benchmark_invalid');
      if (parsed.data.note && containsKnownCredential(parsed.data.note))
        return refuse(c, 'task_benchmark_invalid', {
          issues: [
            {
              file: 'request',
              path: 'note',
              message: 'looks like it holds a credential',
            },
          ],
        });
      const first = authorize(c, parsed.data.taskCreatedAt, false);
      if ('refusal' in first) return refuse(c, first.refusal);
      const runId = c.req.param('runId') ?? '';
      const index = Number(c.req.param('index'));
      try {
        const run = deps.store.read(first.task.id, first.task.createdAt, runId);
        const arm = run?.arms.find((entry) => entry.index === index);
        if (!run || !arm || !Number.isInteger(index))
          return refuse(c, 'task_benchmark_replay_not_found');
        if (ACTIVE_ARM.has(arm.state) || !arm.sessionId)
          return refuse(c, 'task_benchmark_invalid', {
            issues: [
              {
                file: 'request',
                path: `arms[${index}]`,
                message: 'has no finished output to judge',
              },
            ],
          });
        const { verdict, note } = parsed.data;
        const at = now().toISOString();
        let lapsed: TaskBenchmarkReplayRefusalCode | undefined;
        const updated = await deps.store.update(
          first.task.id,
          first.task.createdAt,
          runId,
          (current) => {
            // Judged again under the store's lock, right before the write.
            const check = authorize(c, parsed.data.taskCreatedAt, false);
            if ('refusal' in check) {
              lapsed = check.refusal;
              return current;
            }
            return {
              ...current,
              updatedAt: at,
              arms: current.arms.map((entry) => {
                if (entry.index !== index) return entry;
                const { humanVerdict: _previous, ...rest } = entry;
                return verdict === null
                  ? rest
                  : {
                      ...rest,
                      humanVerdict: {
                        verdict,
                        ...(note?.trim() ? { note: note.trim() } : {}),
                        by: first.principalId,
                        at,
                      },
                    };
              }),
            };
          },
        );
        if (lapsed) return refuse(c, lapsed);
        const current = authorize(c, parsed.data.taskCreatedAt, false);
        if ('refusal' in current) return refuse(c, current.refusal);
        if (!updated) return refuse(c, 'task_benchmark_replay_not_found');
        const [runView] = await view(current.task, [updated]);
        const final = authorize(c, first.task.createdAt, false);
        return 'refusal' in final ? refuse(c, final.refusal) : ok(c, runView);
      } catch (error) {
        deps.logger?.warn('Task benchmark verdict could not be recorded', {
          taskId: first.task.id,
          runId,
          error: error instanceof Error ? error.message : String(error),
        });
        return refuse(c, 'task_benchmark_unavailable');
      }
    },
  );

  return app;
}
