/**
 * Scheduler Routes — scheduled job management
 */

import {
  automationTargetConversationId,
  SCHEDULER_JOB_AGENT_UNKNOWN,
  SCHEDULER_JOB_NAME_TAKEN,
  SCHEDULER_JOB_OWNER_ONLY,
  SCHEDULER_JOB_WONT_RUN,
  type SchedulerAutomationCreator,
  type SchedulerAutomationTarget,
  type SchedulerJob,
  type SchedulerManualRunReceipt,
} from '@kontourai/station-contracts/scheduler';
import { standingAgentIdForRoutine } from '@kontourai/station-contracts/standing-agents';
import {
  isHostedSessionReadAuthority,
  type SessionReadAuthority,
} from '@kontourai/station-contracts/tenancy';
import { type Context, Hono } from 'hono';
import { isOperatorInPersonNotAgent } from '../../security/coding-authority.js';
import {
  SchedulerJobConflictError,
  SchedulerJobNotFoundError,
  SchedulerJobNotOwnersError,
  SchedulerJobRunningError,
  type SchedulerProposalCreate,
  SchedulerRequestKeyExpiredError,
  SchedulerRequestKeyReusedError,
} from '../../services/scheduling/builtin-scheduler.js';
import {
  JOB_IS_THE_OWNERS_TO_SET,
  JOB_WONT_RUN_REASON,
} from '../../services/scheduling/job-owner-hold.js';
import { readableRunOutcomes } from '../../services/scheduling/readable-run-outcomes.js';
import { SchedulerStorageUnavailableError } from '../../services/scheduling/scheduler-ledger.js';
import {
  SchedulerChatDeletedError,
  SchedulerPausedCreateUnsupportedError,
  SchedulerScheduleInvalidError,
  type SchedulerService,
} from '../../services/scheduling/scheduler-service.js';
import { schedulerManagementOperations } from '../../telemetry/metrics.js';
import { boundedIntQuery } from '../../utils/bounded-int-query.js';
import { isRecord } from '../../utils/is-record.js';
import type { Logger } from '../../utils/logger.js';
import {
  addJobSchema,
  editJobSchema,
  errorMessage,
  getBody,
  param,
  validate,
} from '../schemas/schemas.js';
import { sseKeepalive, streamSSE } from '../sse-response.js';

function publicManualRunMessage(
  outcome: SchedulerManualRunReceipt['outcome'],
  detail?: string,
) {
  return outcome === 'completed'
    ? 'Scheduler job completed.'
    : outcome === 'deferred'
      ? (detail ?? 'Scheduler job deferred behind the execution limit.')
      : outcome === 'failed'
        ? 'Scheduler job failed. Inspect the associated run for details.'
        : outcome === 'refused'
          ? (detail ?? 'Scheduler job refused. Inspect the run for its reason.')
          : 'Scheduler job may have started. Inspect the associated run before acting again.';
}

function publicManualRunReceipt(
  result: SchedulerManualRunReceipt,
): SchedulerManualRunReceipt | undefined {
  // Do not publish a receipt that cannot identify an exact run. Legacy
  // callers still receive `output`; receipt-aware clients will surface the
  // observation limitation rather than guessing from a job name.
  if (typeof result.runId !== 'string' || result.runId.trim().length === 0)
    return undefined;
  const message = publicManualRunMessage(result.outcome);
  return { outcome: result.outcome, message, runId: result.runId };
}

function observeSchedulerManagement(
  op:
    | 'create_job'
    | 'edit_job'
    | 'run_job'
    | 'enable_job'
    | 'disable_job'
    | 'delete_job'
    | 'take_over_job',
) {
  try {
    schedulerManagementOperations.add(1, { op });
  } catch {
    // Metrics are observability only. Do not change an authenticated run's
    // provider outcome because an OTel exporter is unavailable.
  }
}

/** See `createJobProposalApproval` (`routes/orchestration/agent-schedule.ts`). */
export interface JobProposalApproval {
  admit(
    c: Context,
    proposalId: string,
    body: Record<string, unknown>,
    requestKey?: string,
  ): /**
   * Admitted and claimed: `commit` after the job is created, `revert` if
   * creating it failed.
   */
    | {
        readonly ok: true;
        readonly binding: SchedulerProposalCreate;
        commit(result: { name: string; jobId?: string }): void;
        revert(): void;
      }
    | {
        readonly ok: false;
        readonly status: 403 | 404 | 409;
        readonly code: string;
        readonly error: string;
      };
}

/**
 * Whether this request may point an automation at `target`, and who its
 * runs act as. A person must be able to continue the conversation; an
 * agent's request may only name its own conversation. Runtime composition
 * supplies it (`agent-schedule-composition.ts`).
 */
export type AutomationTargetAdmission = (
  c: Context,
  target: SchedulerAutomationTarget,
) =>
  | { readonly ok: true; readonly createdBy: SchedulerAutomationCreator }
  | {
      readonly ok: false;
      readonly status: 403 | 404;
      readonly code: string;
      readonly error: string;
    };

/** The admitted creator for a body's target, or the refusal response. */
function admitTarget(
  c: Context,
  admission: AutomationTargetAdmission | undefined,
  target: SchedulerAutomationTarget | null | undefined,
): { createdBy?: SchedulerAutomationCreator } | { refused: Response } {
  if (!target) return {};
  if (!admission)
    return {
      refused: c.json(
        {
          success: false,
          code: 'automation_target_unavailable',
          error: "This Station can't run an automation in a conversation.",
        },
        503,
      ),
    };
  const admitted = admission(c, target);
  if (!admitted.ok)
    return {
      refused: c.json(
        { success: false, code: admitted.code, error: admitted.error },
        admitted.status,
      ),
    };
  return { createdBy: admitted.createdBy };
}

/**
 * Whether this request may act on an existing automation that targets a
 * conversation (edit, run, enable, disable, delete): every run sends a turn
 * there as the stored creator, so whoever changes or triggers it must be able
 * to continue that conversation, and an agent may only touch automations
 * targeting its own. Decided on the STORED target, whatever the body says.
 */
export type AutomationJobAdmission = (
  c: Context,
  job: SchedulerJob,
  /** Pausing or deleting it: this ends its runs and starts none. */
  ending?: boolean,
) =>
  | {
      readonly ok: true;
      /**
       * Admitted only by the operator-in-person override on a job someone
       * else owns: the operator may manage it, never repoint it.
       */
      readonly operatorOverride?: true;
    }
  | {
      readonly ok: false;
      readonly status: 403 | 404;
      readonly code: string;
      readonly error: string;
    };

/** Who a taken-over job runs as from now on, and where; or why it can't be. */
export type JobTakeOver = (
  c: Context,
  job: SchedulerJob,
) => Promise<
  | {
      readonly owner: SchedulerAutomationCreator;
      /** Only when its runs landed in a chat the owner can't send to. */
      readonly runTarget?: SchedulerAutomationTarget;
    }
  | { readonly refused: 'not-the-owner' | 'agent-unknown' }
>;

export function createSchedulerReadProjection(
  schedulerService: SchedulerService,
  options: {
    mayReadAutomationJob?: (c: Context, job: SchedulerJob) => boolean;
    mayReadAutomationRun?: (
      c: Context,
      job: SchedulerJob,
      run: import('@kontourai/station-contracts/scheduler').SchedulerLogEntry,
    ) => boolean;
  },
) {
  const canReadJob = (c: Context, job: SchedulerJob) =>
    options.mayReadAutomationJob
      ? options.mayReadAutomationJob(c, job)
      : !job.target && !job.projectId;
  const canReadRunSummary = (
    c: Context,
    job: SchedulerJob,
    run: import('@kontourai/station-contracts/runs').RunSummary,
  ) =>
    options.mayReadAutomationRun
      ? options.mayReadAutomationRun(c, job, {
          id: '',
          job: job.name,
          startedAt: run.startedAt,
          success: run.status === 'completed',
          jobId:
            typeof run.metadata?.jobId === 'string'
              ? run.metadata.jobId
              : undefined,
          runTarget: run.metadata?.runTarget as
            | SchedulerJob['target']
            | null
            | undefined,
        })
      : canReadJob(c, job);
  const visibleJobs = async (
    c: Context,
    summaries?: import('@kontourai/station-contracts/runs').RunSummary[],
  ) => {
    const jobs = (await schedulerService.listJobs()).filter((job) =>
      canReadJob(c, job),
    );
    if (jobs.length === 0) return jobs;
    const runs = summaries ?? (await schedulerService.listRunSummaries());
    return jobs.map((job) => {
      // Its own runs, by identity: a deleted automation of the same name
      // left runs too, and nothing here is about those.
      const jobId = job.unattendedPrincipal?.jobId;
      const own = runs.filter(
        (run) =>
          run.providerId === job.provider &&
          run.sourceId === job.name &&
          (!jobId || !run.metadata?.jobId || run.metadata.jobId === jobId),
      );
      const mayRead = (run: (typeof own)[number]) =>
        canReadRunSummary(c, job, run);
      if (own.every(mayRead)) return job;
      const {
        lastRun,
        lastRunMs,
        lastSuccessAt,
        consecutiveFailures,
        recentOutcomes,
        pausedItself,
        stoppedAtTool,
        ...redacted
      } = job;
      // It is about one run, so that run alone decides it.
      const mayReadStop = own.some(
        (run) =>
          run.metadata?.legacyLogId === stoppedAtTool?.runId && mayRead(run),
      );
      // The strip says what may be read; what counts over all of its runs
      // (failures in a row, why it paused) stays out. `lastRun` is the
      // newest run's alone.
      const newest = own.filter((run) => run.status !== 'running').at(-1);
      const readable = readableRunOutcomes(own, mayRead);
      return {
        ...redacted,
        ...(readable ? { recentOutcomes: readable } : {}),
        ...(lastRun && newest?.startedAt === lastRun && mayRead(newest)
          ? { lastRun }
          : {}),
        ...(mayReadStop ? { stoppedAtTool } : {}),
      };
    });
  };

  return { canReadJob, canReadRunSummary, visibleJobs };
}

export function createSchedulerRoutes(
  schedulerService: SchedulerService,
  logger: Logger,
  options: {
    /** Runtime composition derives this only from trusted request ingress. */
    readAuthorityForRequest?: (request: Request) => SessionReadAuthority;
    isRequestPrincipalCurrent?: (request: Request) => boolean;
    /**
     * Approving an agent's job proposal: decides whether this request may
     * create the job a proposal names. Absent: a body naming a proposal is
     * refused.
     */
    jobProposals?: JobProposalApproval;
    /** Absent: a body with a `target` is refused (no conversation runs). */
    admitAutomationTarget?: AutomationTargetAdmission;
    /**
     * #2377 slice D: who an untargeted job's runs act as, resolved from the
     * creating request (a person, or an agent's dispatch actor). Absent or
     * unresolved: the job is stored with no owner and its runs have no
     * Station tools (`ownerNeeded`).
     */
    jobOwner?: (c: Context) => SchedulerAutomationCreator | undefined;
    /**
     * Whether the recorded creator may execute in an existing Project.
     * Absent when this Station cannot create Project jobs.
     */
    maySetProjectJob?: (projectId: string, creatorId: string) => boolean;
    /** The `project-schedules` preview: off refuses a body with `projectId`. */
    projectJobsPreview?: {
      select<T>(branches: { enabled: () => T; disabled: () => T }): T;
    };
    /**
     * Takes these chats' cut-off work off this caller's list of what needs
     * them. Whoever pauses or deletes an automation is done with the run of it
     * that a restart interrupted; the run and its chat stay as they are.
     */
    putAwayCutOffChats?: (
      c: Context,
      conversationIds: readonly string[],
    ) => Promise<void>;
    /**
     * Whether this request acts for the Station's owner, whose Agents alone a
     * job may run. Absent (hosted): anybody's jobs run.
     */
    actsForOwner?: (c: Context) => boolean;
    /** The owner in person takes over a job that won't run. */
    mayTakeOver?: (c: Context) => boolean;
    takeOver?: JobTakeOver;
    /** Absent: every action on a job with a stored target is refused. */
    admitAutomationJob?: AutomationJobAdmission;
    mayReadAutomationJob?: (c: Context, job: SchedulerJob) => boolean;
    mayReadAutomationRun?: (
      c: Context,
      job: SchedulerJob,
      run: import('@kontourai/station-contracts/scheduler').SchedulerLogEntry,
    ) => boolean;
    /**
     * #5869: whether this request is a held automation chat's own Agent and
     * a job whose runs land in `targetConversationId` (undefined: a new
     * Session each run) would start work outside its chat and delegates.
     * Then adding, editing, enabling or running it is refused.
     */
    heldCallerStartsOutside?: (
      c: Context,
      targetConversationId: string | undefined,
    ) => boolean;
    /** The refusal for {@link heldCallerStartsOutside}. */
    heldStartRefusal?: (c: Context) => Response;
    /**
     * #5869: whether a conversation is a held automation chat kept from this
     * request (another chat's Agent). A job whose runs land there keeps its
     * state and schedule in the list, but its logs are refused.
     */
    heldConversationFromRequest?: (
      c: Context,
      conversationId: string,
    ) => boolean;
    /** The refusal for {@link heldConversationFromRequest}. */
    heldReadRefusal?: (c: Context) => Response;
  } = {},
) {
  const app = new Hono();

  const projectJobNotFound = (c: Context) =>
    c.json(
      {
        success: false,
        code: 'project_not_found',
        error: 'Project not found.',
      },
      404,
    );
  const jobNotFound = (c: Context) =>
    c.json({ success: false, error: 'Job not found' }, 404);
  /** #5869: a held chat's Agent starts no work outside its chat. */
  const heldStart = (
    c: Context,
    target: SchedulerAutomationTarget | null | undefined,
  ) =>
    options.heldCallerStartsOutside?.(
      c,
      automationTargetConversationId(target ?? undefined),
    ) === true
      ? (options.heldStartRefusal?.(c) ??
        c.json({ success: false, error: 'Job not found' }, 404))
      : undefined;
  const findJobByName = async (name: string) =>
    (await schedulerService.listJobs()).find((job) => job.name === name);

  const ownerOnly = (c: Context) =>
    c.json(
      {
        success: false,
        code: SCHEDULER_JOB_OWNER_ONLY,
        error: JOB_IS_THE_OWNERS_TO_SET,
        persisted: false,
      },
      403,
    );

  /**
   * Why this request may not make the job run (edit it, start it, turn it on),
   * decided once the job is one it may see. Turning it off and deleting it
   * start nothing, so they stay with whoever had them.
   */
  const refusesToRun = (c: Context, job: SchedulerJob) => {
    if (options.actsForOwner?.(c) === false) return ownerOnly(c);
    return job.wontRun
      ? c.json(
          {
            success: false,
            code: SCHEDULER_JOB_WONT_RUN,
            error: `${JOB_WONT_RUN_REASON[job.wontRun]} Take it over first.`,
            persisted: false,
          },
          409,
        )
      : undefined;
  };

  /**
   * Returns the stored job the caller may act on, or a refusal. A legacy
   * ownerless job without a target or Project keeps its operator authority.
   */
  const admitStoredJob = async (
    c: Context,
    name: string,
    optionsForAction: {
      readonly requiresProjectExecute?: boolean;
      readonly edit?: { readonly target?: unknown };
      /** Answer a Project job like a missing one, before owner admission. */
      readonly hidesProjectJobs?: boolean;
      /** Pausing or deleting it ({@link AutomationJobAdmission}). */
      readonly ending?: boolean;
    } = {},
  ): Promise<SchedulerJob | Response> => {
    const job = await findJobByName(name);
    const expectedJobId = c.req.query('jobId');
    if (
      !job ||
      (optionsForAction.hidesProjectJobs && job.projectId) ||
      (expectedJobId !== undefined &&
        expectedJobId !== job.unattendedPrincipal?.jobId)
    )
      return jobNotFound(c);
    if (job.provider === 'built-in' && standingAgentIdForRoutine(job.name))
      return c.json(
        {
          success: false,
          code: 'standing_agent_routine',
          error: 'Manage this routine in Orbit.',
        },
        403,
      );
    if (!job.target && !job.createdBy && !job.projectId) return job;
    if (!options.admitAutomationJob)
      return c.json(
        job.target
          ? {
              success: false,
              code: 'automation_target_unavailable',
              error: "This Station can't run an automation in a conversation.",
            }
          : {
              success: false,
              code: 'automation_owner_unavailable',
              error: "This Station can't check who owns this job.",
            },
        503,
      );
    const admitted = options.admitAutomationJob(
      c,
      job,
      optionsForAction.ending === true,
    );
    if (!admitted.ok)
      return c.json(
        { success: false, code: admitted.code, error: admitted.error },
        admitted.status,
      );
    if (
      optionsForAction.requiresProjectExecute &&
      job.projectId &&
      (!job.createdBy ||
        !options.maySetProjectJob?.(job.projectId, job.createdBy.userId))
    )
      return projectJobNotFound(c);
    // Its runs act as the owner, so a target the operator chose would run
    // as the owner in a conversation the owner never chose (a dedicated one
    // would even be started as them). Only the owner points their own job.
    if (
      admitted.operatorOverride &&
      optionsForAction.edit?.target !== undefined &&
      optionsForAction.edit.target !== null
    )
      return c.json(
        {
          success: false,
          code: 'automation_target_owner_only',
          error: "Only this job's owner can point it at a conversation.",
        },
        403,
      );
    return job;
  };

  const { canReadJob, canReadRunSummary, visibleJobs } =
    createSchedulerReadProjection(schedulerService, options);

  // Scheduler storage and scheduler-originated output have no durable tenant
  // binding.  Do not expose a partially filtered API: every read, SSE frame,
  // webhook, and mutation is unavailable in hosted mode until that storage is
  // explicitly tenant-bound. Runtime composition supplies the callback.
  app.use('*', async (c, next) => {
    const authority = options.readAuthorityForRequest?.(c.req.raw);
    if (authority && isHostedSessionReadAuthority(authority)) {
      return c.json({ success: false, error: 'Scheduler not found' }, 404);
    }
    await next();
  });

  // List registered scheduler providers (for UI dropdown)
  app.get('/providers', (c) => {
    return c.json({ success: true, data: schedulerService.listProviders() });
  });

  // SSE endpoint for real-time job events
  app.get('/events', (c) => {
    return streamSSE(c, async (stream) => {
      const isCurrent = () => {
        try {
          return options.isRequestPrincipalCurrent?.(c.req.raw) ?? true;
        } catch (error) {
          logger.error('Scheduler stream access check failed', { error });
          return false;
        }
      };
      const maySend = () => {
        if (stream.aborted || stream.closed) return false;
        if (isCurrent()) return true;
        stream.abort();
        return false;
      };
      const unsub = schedulerService.subscribe((data) => {
        void (async () => {
          if (!maySend()) return;
          const event = JSON.parse(data) as {
            job?: unknown;
            provider?: unknown;
            id?: unknown;
          };
          if (
            typeof event.job !== 'string' ||
            typeof event.provider !== 'string'
          )
            return;
          const job = (await schedulerService.listJobs()).find(
            (candidate) =>
              candidate.name === event.job &&
              candidate.provider === event.provider,
          );
          if (!maySend() || !job) return;
          if (typeof event.id === 'string') {
            const logs = await schedulerService.getJobLogsForProvider(
              event.provider,
              event.job,
              50,
            );
            const run = logs.find((entry) => entry.id === event.id);
            if (
              !maySend() ||
              !run ||
              !options.mayReadAutomationRun?.(c, job, run)
            )
              return;
          } else if (!canReadJob(c, job)) return;
          await stream.writeSSE({ data });
        })().catch((e) => logger.error('SSE write failed', { error: e }));
      });
      const stopKeepAlive = sseKeepalive(stream, undefined, {
        isCurrent,
        onWriteError: (e) => logger.error('SSE ping failed', { error: e }),
      });
      try {
        if (!stream.aborted)
          await new Promise<void>((resolve) => stream.onAbort(resolve));
      } finally {
        stopKeepAlive();
        unsub();
      }
    });
  });

  // Webhook receiver (from scheduler provider)
  app.post('/webhook', async (c) => {
    try {
      const event = await c.req.json();
      if (!isRecord(event))
        return c.json(
          { success: false, error: 'Expected a scheduler event object.' },
          400,
        );
      logger.info('Scheduler webhook event', { event });
      schedulerService.broadcast(event);
      return c.json({ success: true });
    } catch (error: unknown) {
      logger.error('Webhook parse error', { error });
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.get('/jobs', async (c) => {
    try {
      const jobs = await visibleJobs(c);
      const weekStart = c.req.query('weekStart');
      const data =
        weekStart === undefined
          ? jobs
          : schedulerService.projectWeek(
              jobs,
              weekStart,
              c.req.query('displayZone'),
            );
      return c.json({ success: true, data });
    } catch (error: unknown) {
      logger.error('Failed to list scheduler jobs', { error });
      return c.json(
        { success: false, error: errorMessage(error) },
        schedulerErrorStatus(error),
      );
    }
  });

  app.get('/stats', async (c) => {
    try {
      const [data, runs] = await Promise.all([
        schedulerService.getStats(),
        schedulerService.listRunSummaries(),
      ]);
      const jobs = await visibleJobs(c, runs);
      for (const [provider, stats] of Object.entries(data.providers)) {
        stats.jobs = stats.jobs.flatMap((stat) => {
          const job = jobs.find(
            (candidate) =>
              candidate.provider === provider && candidate.name === stat.name,
          );
          if (!job) return [];
          const visible = runs.filter(
            (run) =>
              run.providerId === provider &&
              run.sourceId === job.name &&
              run.status !== 'running' &&
              canReadRunSummary(c, job, run),
          );
          const successes = visible.filter(
            (run) => run.status === 'completed',
          ).length;
          return [
            {
              name: stat.name,
              total: visible.length,
              successes,
              failures: visible.length - successes,
              success_rate: visible.length
                ? Math.round((successes / visible.length) * 100)
                : 0,
            },
          ];
        });
      }
      const entries = Object.values(data.providers).flatMap(
        (provider) => provider.jobs,
      );
      const totalRuns = entries.reduce(
        (total, entry) => total + entry.total,
        0,
      );
      data.summary = {
        totalJobs: entries.length,
        totalRuns,
        successRate: totalRuns
          ? Math.round(
              (entries.reduce((total, entry) => total + entry.successes, 0) /
                totalRuns) *
                100,
            )
          : 0,
      };
      return c.json({ success: true, data });
    } catch (error: unknown) {
      logger.error('Failed to get scheduler stats', { error });
      return c.json(
        { success: false, error: errorMessage(error) },
        schedulerErrorStatus(error),
      );
    }
  });

  app.get('/status', async (c) => {
    try {
      const [status, jobs] = await Promise.all([
        schedulerService.getStatus(),
        visibleJobs(c),
      ]);
      // Whether a job this person sets up would run, so nobody is offered one
      // that wouldn't.
      const data = {
        ...status,
        maySetUp: options.actsForOwner?.(c) ?? true,
        mayTakeOver: options.mayTakeOver?.(c) ?? false,
      };
      for (const [provider, status] of Object.entries(data.providers)) {
        status.jobCount = jobs.filter(
          (job) => job.provider === provider,
        ).length;
      }
      if (isOperatorInPersonNotAgent(c.req.raw) && data.providers['built-in']) {
        data.providers['built-in'].rowIssues =
          schedulerService.readBuiltinRowIssues();
      }
      return c.json({ success: true, data });
    } catch (error: unknown) {
      logger.error('Failed to get scheduler status', { error });
      return c.json(
        { success: false, error: errorMessage(error) },
        schedulerErrorStatus(error),
      );
    }
  });

  app.get('/jobs/preview-schedule', async (c) => {
    try {
      const cron = c.req.query('cron');
      if (!cron)
        return c.json({ success: false, error: 'cron is required' }, 400);
      // The projection caps a preview at 1000 occurrences.
      const count =
        boundedIntQuery(c.req.query('count'), { min: 0, max: 1000 }) ?? 5;
      // #1536 D1: the zone travels with the expression or the projection is
      // wrong for every zoned schedule.
      const timezone = c.req.query('timezone') || undefined;
      const data = await schedulerService.previewSchedule(
        cron,
        count,
        timezone,
      );
      return c.json({ success: true, data });
    } catch (error: unknown) {
      logger.error('Failed to preview schedule', { error });
      return c.json(
        { success: false, error: errorMessage(error) },
        schedulerErrorStatus(error),
      );
    }
  });

  app.get('/jobs/:target/logs', async (c) => {
    try {
      const name = param(c, 'target');
      const providerId = c.req.query('providerId');
      const jobs = await schedulerService.listJobs();
      const job = jobs.find(
        (candidate) =>
          candidate.name === name &&
          (!providerId || candidate.provider === providerId),
      );
      if (!job) return jobNotFound(c);
      if (job.projectId && !canReadJob(c, job)) return jobNotFound(c);
      const count =
        boundedIntQuery(c.req.query('count'), { min: 1, max: 1000 }) ?? 20;
      const data = providerId
        ? await schedulerService.getJobLogsForProvider(
            providerId,
            param(c, 'target'),
            count,
          )
        : await schedulerService.getJobLogs(param(c, 'target'), count);
      const visible = data.filter((run) =>
        options.mayReadAutomationRun
          ? options.mayReadAutomationRun(c, job, run)
          : canReadJob(c, job),
      );
      if (!canReadJob(c, job) && visible.length === 0) return jobNotFound(c);
      // #5869: decided after the route's own read. A read that throws counts
      // as held.
      const landsIn = new Set(
        [job.target, ...visible.map((run) => run.runTarget)].flatMap(
          (target) => {
            const id = automationTargetConversationId(target ?? undefined);
            return id ? [id] : [];
          },
        ),
      );
      const held = [...landsIn].some((id) => {
        if (!options.heldConversationFromRequest) return false;
        try {
          return options.heldConversationFromRequest(c, id);
        } catch {
          return true;
        }
      });
      if (held) return options.heldReadRefusal?.(c) ?? jobNotFound(c);
      return c.json({ success: true, data: visible });
    } catch (error: unknown) {
      logger.error('Failed to get job logs', { error });
      return c.json(
        { success: false, error: errorMessage(error) },
        schedulerErrorStatus(error),
      );
    }
  });

  // A create the validator refuses is refused before anything is stored, and
  // its answer says so (`persisted: false`), so the form may show its words.
  app.post(
    '/jobs',
    validate(addJobSchema, { writeRefusal: true }),
    async (c) => {
      try {
        if (options.actsForOwner?.(c) === false) return ownerOnly(c);
        const { proposalId, requestKey, ...body } = getBody(c) as {
          proposalId?: string;
        } & Parameters<SchedulerService['addJob']>[0];
        if (body.name && standingAgentIdForRoutine(body.name))
          return c.json(
            {
              success: false,
              error: 'Choose a different job name.',
              persisted: false,
            },
            400,
          );
        const held = heldStart(c, body.target);
        if (held) return held;
        const approval =
          proposalId === undefined
            ? undefined
            : options.jobProposals
              ? options.jobProposals.admit(c, proposalId, body, requestKey)
              : ({
                  ok: false,
                  status: 404,
                  code: 'job_proposal_not_found',
                  error: 'Job proposal not found',
                } as const);
        if (approval && !approval.ok)
          return c.json(
            {
              success: false,
              code: approval.code,
              error: approval.error,
              persisted: false,
            },
            approval.status,
          );
        if (body.projectId !== undefined && !options.maySetProjectJob) {
          approval?.revert();
          return c.json(
            {
              success: false,
              code: 'project_schedule_unavailable',
              persisted: false,
              error: "This Station can't run a schedule as a Project Task.",
            },
            503,
          );
        }
        if (
          body.projectId !== undefined &&
          options.projectJobsPreview?.select({
            enabled: () => false,
            disabled: () => true,
          })
        ) {
          approval?.revert();
          return c.json(
            {
              success: false,
              error:
                'Enable Project schedules in Settings → Advanced → Feature previews.',
              code: 'feature_preview_disabled',
              persisted: false,
              previewId: 'project-schedules',
              settingsPath:
                '/settings?view=feature-previews&highlight=feature-previews',
            },
            404,
          );
        }
        const admitted = admitTarget(
          c,
          options.admitAutomationTarget,
          body.target,
        );
        if ('refused' in admitted) {
          approval?.revert();
          return admitted.refused;
        }
        let created: Awaited<ReturnType<SchedulerService['createJob']>>;
        try {
          // #2377 slice D: an untargeted job records its owner too.
          const owner = body.target ? undefined : options.jobOwner?.(c);
          const projectId = body.projectId?.trim();
          if (
            projectId !== undefined &&
            (!owner || !options.maySetProjectJob?.(projectId, owner.userId))
          ) {
            approval?.revert();
            return projectJobNotFound(c);
          }
          observeSchedulerManagement('create_job');
          const input = {
            ...body,
            ...(!approval && requestKey ? { requestKey } : {}),
            ...(projectId === undefined ? {} : { projectId }),
            ...admitted,
            ...(owner ? { createdBy: owner } : {}),
          };
          created = approval
            ? await schedulerService.createJob(input, approval.binding)
            : await schedulerService.createJob(input);
        } catch (error) {
          if (
            error instanceof SchedulerJobConflictError ||
            error instanceof SchedulerRequestKeyReusedError ||
            error instanceof SchedulerScheduleInvalidError
          )
            approval?.revert();
          throw error;
        }
        approval?.commit(created);
        // `name` is the slug the job was stored under, which the scheduler may
        // have picked from the display name.
        return c.json({
          success: true,
          data: {
            output: created.output,
            name: created.name,
            ...(created.jobId ? { jobId: created.jobId } : {}),
            ...(created.replayed ? { replayed: true } : {}),
          },
        });
      } catch (error: unknown) {
        logger.error('Failed to add job', { error });
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            // Both refusals are made before anything is stored, and say so.
            ...(error instanceof SchedulerJobConflictError
              ? { code: SCHEDULER_JOB_NAME_TAKEN, persisted: false }
              : error instanceof SchedulerRequestKeyReusedError
                ? { code: 'request_key_reused', persisted: false }
                : error instanceof SchedulerPausedCreateUnsupportedError
                  ? {
                      code: 'scheduler_paused_create_unsupported',
                      persisted: false,
                    }
                  : {}),
          },
          schedulerErrorStatus(error),
        );
      }
    },
  );

  app.put('/jobs/:target', validate(editJobSchema), async (c) => {
    try {
      const opts = getBody(c) as Record<string, unknown>;
      const name = param(c, 'target');
      const job = await admitStoredJob(c, name, {
        requiresProjectExecute: true,
        edit: opts,
      });
      if (job instanceof Response) return job;
      const wontRun = refusesToRun(c, job);
      if (wontRun) return wontRun;
      // The target the job will have: the edit's, else the stored one.
      const held = heldStart(
        c,
        opts.target === undefined
          ? job.target
          : (opts.target as SchedulerAutomationTarget | null),
      );
      if (held) return held;
      const admitted = admitTarget(
        c,
        options.admitAutomationTarget,
        opts.target as SchedulerAutomationTarget | null | undefined,
      );
      if ('refused' in admitted) return admitted.refused;
      observeSchedulerManagement('edit_job');
      const output = await schedulerService.editJob(
        name,
        { ...opts, ...admitted },
        job,
      );
      return c.json({ success: true, data: { output } });
    } catch (error: unknown) {
      logger.error('Failed to edit job', { error });
      return c.json(
        { success: false, error: errorMessage(error) },
        schedulerErrorStatus(error),
      );
    }
  });

  app.post('/jobs/:target/run', async (c) => {
    const target = param(c, 'target');
    try {
      const job = await admitStoredJob(c, target, {
        requiresProjectExecute: true,
      });
      if (job instanceof Response) return job;
      const wontRun = refusesToRun(c, job);
      if (wontRun) return wontRun;
      const held = heldStart(c, job.target);
      if (held) return held;
      observeSchedulerManagement('run_job');
      // An optional request key: the same key again is the same run. Only the
      // key and the job's own id are read; nothing else in the body matters.
      const sent = (await c.req.json().catch(() => undefined)) as
        | { requestKey?: unknown; jobId?: unknown }
        | undefined;
      const requestKey =
        typeof sent?.requestKey === 'string' &&
        sent.requestKey.length >= 8 &&
        sent.requestKey.length <= 100
          ? sent.requestKey
          : undefined;
      // A key sent with the id of the job it was made for is refused, before
      // anything is claimed, when that name now belongs to another job (the
      // first was deleted and its name used again): the key would otherwise
      // start a run of a job its person never meant.
      if (
        typeof sent?.jobId === 'string' &&
        sent.jobId !== job.unattendedPrincipal?.jobId
      )
        return c.json(
          {
            success: false,
            error: 'That automation was replaced since this request was made.',
            code: 'request_key_job_mismatch',
            persisted: false,
          },
          409,
        );
      const result = await schedulerService.runJob(target, job, requestKey);
      // Provider/storage diagnostics belong to the protected run record, not
      // this public envelope. Keep the old output field stable and add only a
      // projected, non-authorizing receipt.
      const receipt = publicManualRunReceipt(result);
      const output = publicManualRunMessage(result.outcome, result.message);
      const data = receipt ? { output, receipt } : { output };
      if (result.outcome === 'completed') {
        // Keep the established `{data:{output}}` success contract.  The
        // receipt is additive: older CLI/plugin clients can continue to read
        // `output`, while receipt-aware clients can observe the exact run.
        return c.json({
          success: true,
          data,
        });
      }
      return c.json(
        result.outcome === 'indeterminate'
          ? {
              success: false,
              data,
              error: output,
              code: 'scheduler_run_indeterminate',
              outcome: 'indeterminate',
            }
          : result.outcome === 'deferred'
            ? {
                success: false,
                data,
                error: output,
                code: 'scheduler_run_deferred',
                outcome: 'deferred',
              }
            : {
                success: false,
                data,
                error: output,
                ...(result.outcome === 'refused'
                  ? { code: 'scheduler_run_refused', outcome: 'refused' }
                  : {}),
              },
        result.outcome === 'indeterminate' || result.outcome === 'deferred'
          ? 409
          : 422,
      );
    } catch (error: unknown) {
      logger.error('Failed to run job', { error });
      return c.json(
        {
          success: false,
          error: errorMessage(error),
          // Not marked as stored nothing: the first press may have run.
          ...(error instanceof SchedulerRequestKeyExpiredError
            ? { code: 'request_key_expired' }
            : {}),
        },
        schedulerErrorStatus(error),
      );
    }
  });

  app.post('/jobs/:target/monitor/restart', async (c) => {
    try {
      const target = param(c, 'target');
      const job = await admitStoredJob(c, target, { hidesProjectJobs: true });
      if (job instanceof Response) return job;
      const wontRun = refusesToRun(c, job);
      if (wontRun) return wontRun;
      const held = heldStart(c, job.target);
      if (held) return held;
      const output = await schedulerService.restartMonitor(target, job);
      return c.json({ success: true, data: { output } });
    } catch (error: unknown) {
      return c.json(
        { success: false, error: errorMessage(error) },
        schedulerErrorStatus(error),
      );
    }
  });

  app.post('/jobs/:target/monitor/resolve', async (c) => {
    try {
      const target = param(c, 'target');
      const job = await admitStoredJob(c, target, { hidesProjectJobs: true });
      if (job instanceof Response) return job;
      const body = (await c.req.json().catch(() => undefined)) as
        | { triggerId?: unknown; action?: unknown }
        | null
        | undefined;
      if (
        typeof body?.triggerId !== 'string' ||
        !body.triggerId.trim() ||
        body.action !== 'resolve'
      )
        return c.json(
          { success: false, error: 'Invalid monitor resolution evidence' },
          400,
        );
      const output = await schedulerService.resolveIndeterminateMonitor(
        target,
        {
          triggerId: body.triggerId,
          action: 'resolve',
        },
        job,
      );
      return c.json({ success: true, data: { output } });
    } catch (error: unknown) {
      return c.json(
        { success: false, error: errorMessage(error) },
        schedulerErrorStatus(error),
      );
    }
  });

  const cutOffChats = (jobId: string | undefined): string[] => {
    if (!options.putAwayCutOffChats || !jobId) return [];
    try {
      return schedulerService.chatsCutOffBy(jobId);
    } catch (error) {
      logger.warn('Cut-off chats of an automation could not be read', {
        error: errorMessage(error),
      });
      return [];
    }
  };
  /** The pause or the deletion is done by now: this never undoes or fails it. */
  const putAway = async (c: Context, conversationIds: readonly string[]) => {
    if (conversationIds.length === 0) return;
    try {
      await options.putAwayCutOffChats?.(c, conversationIds);
    } catch (error) {
      logger.warn('Cut-off chats of an automation still need somebody', {
        error: errorMessage(error),
      });
    }
  };

  app.put('/jobs/:target/enable', async (c) => {
    try {
      const name = param(c, 'target');
      const job = await admitStoredJob(c, name, {
        requiresProjectExecute: true,
      });
      if (job instanceof Response) return job;
      const wontRun = refusesToRun(c, job);
      if (wontRun) return wontRun;
      const held = heldStart(c, job.target);
      if (held) return held;
      observeSchedulerManagement('enable_job');
      await schedulerService.enableJob(name, job);
      return c.json({ success: true });
    } catch (error: unknown) {
      logger.error('Failed to enable job', { error });
      return c.json(
        { success: false, error: errorMessage(error) },
        schedulerErrorStatus(error),
      );
    }
  });

  // The job as the owner saw it is the one they take: its id names it, and
  // nobody but the owner can change what it does.
  app.post('/jobs/:target/take-over', async (c) => {
    try {
      const name = param(c, 'target');
      const body = (await c.req.json().catch(() => undefined)) as
        | { jobId?: unknown }
        | null
        | undefined;
      const job = await findJobByName(name);
      const taken = job
        ? await options.takeOver?.(c, job)
        : options.actsForOwner?.(c) === true
          ? undefined
          : { refused: 'not-the-owner' as const };
      // Before anything about the job, which somebody else may not know of.
      if (taken && 'refused' in taken && taken.refused === 'not-the-owner')
        return ownerOnly(c);
      if (
        !job?.wontRun ||
        !taken ||
        body?.jobId !== job.unattendedPrincipal?.jobId ||
        typeof body?.jobId !== 'string'
      )
        return jobNotFound(c);
      if ('refused' in taken)
        return c.json(
          {
            success: false,
            code: SCHEDULER_JOB_AGENT_UNKNOWN,
            error:
              "It writes in somebody else's chat, and Station can't tell which Agent answers there. Create it again as your own.",
            persisted: false,
          },
          409,
        );
      observeSchedulerManagement('take_over_job');
      await schedulerService.takeOverJob(name, {
        jobId: body.jobId,
        owner: taken.owner,
        ...(taken.runTarget ? { runTarget: taken.runTarget } : {}),
      });
      return c.json({ success: true });
    } catch (error: unknown) {
      logger.error('Failed to take over job', { error });
      return c.json(
        {
          success: false,
          ...(error instanceof SchedulerJobRunningError
            ? { code: error.code }
            : {}),
          error: errorMessage(error),
        },
        schedulerErrorStatus(error),
      );
    }
  });

  app.put('/jobs/:target/disable', async (c) => {
    try {
      const name = param(c, 'target');
      const job = await admitStoredJob(c, name, { ending: true });
      if (job instanceof Response) return job;
      observeSchedulerManagement('disable_job');
      const cutOff = cutOffChats(job.unattendedPrincipal?.jobId);
      await schedulerService.disableJob(name, job);
      await putAway(c, cutOff);
      return c.json({ success: true });
    } catch (error: unknown) {
      logger.error('Failed to disable job', { error });
      return c.json(
        { success: false, error: errorMessage(error) },
        schedulerErrorStatus(error),
      );
    }
  });

  app.delete('/jobs/:target', async (c) => {
    try {
      const name = param(c, 'target');
      const job = await admitStoredJob(c, name, { ending: true });
      if (job instanceof Response) return job;
      observeSchedulerManagement('delete_job');
      const cutOff = cutOffChats(job.unattendedPrincipal?.jobId);
      await schedulerService.removeJob(name, job);
      await putAway(c, cutOff);
      return c.json({ success: true });
    } catch (error: unknown) {
      logger.error('Failed to remove job', { error });
      return c.json(
        { success: false, error: errorMessage(error) },
        schedulerErrorStatus(error),
      );
    }
  });

  return app;
}

function schedulerErrorStatus(
  error: unknown,
): 400 | 403 | 404 | 409 | 500 | 503 {
  if (error instanceof SchedulerJobNotOwnersError) return 403;
  // #1536 R3: a schedule the projector cannot evaluate is the CALLER's, so it
  // is a 400 carrying `validateSchedule`'s own message — not a 500 that reads
  // as a server fault for an operator's typo in a zone name.
  if (
    error instanceof SchedulerScheduleInvalidError ||
    error instanceof SchedulerPausedCreateUnsupportedError
  )
    return 400;
  if (error instanceof SchedulerJobConflictError) return 409;
  if (error instanceof SchedulerChatDeletedError) return 409;
  if (error instanceof SchedulerJobRunningError) return 409;
  if (error instanceof SchedulerRequestKeyReusedError) return 409;
  if (error instanceof SchedulerRequestKeyExpiredError) return 409;
  if (error instanceof SchedulerJobNotFoundError) return 404;
  return error instanceof SchedulerStorageUnavailableError ? 503 : 500;
}
