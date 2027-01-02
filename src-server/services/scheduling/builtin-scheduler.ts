import { createHash } from 'node:crypto';
import { type Schedule, validateSchedule } from '@kontourai/ephemeris';
import { isInboundWebhookTokenId } from '@kontourai/station-contracts/inbound-webhook';
import {
  AUTOMATION_RUN_POLICY,
  SCHEDULER_EXECUTION_LIMITS,
  SCHEDULER_JOB_RUNNING,
  type SchedulerAutomationCreator,
  type SchedulerAutomationTarget,
  type SchedulerConcurrencyDisposition,
  type SchedulerEvent,
  type SchedulerManualRunReceipt,
  sameDedicatedScheduleTarget,
  schedulerJobSlugCandidates,
} from '@kontourai/station-contracts/scheduler';
import type {
  AddJobOpts,
  SchedulerCapability,
  SchedulerJob,
  SchedulerLogEntry,
  SchedulerProviderStats,
  SchedulerProviderStatus,
} from '../../providers/provider-contracts.js';
import type { ISchedulerProvider } from '../../providers/provider-interfaces.js';
import {
  schedulerConcurrencyDeferrals,
  schedulerHealthy,
} from '../../telemetry/metrics.js';
import { errorMessage } from '../../utils/error-message.js';
import type { Logger } from '../../utils/logger.js';
import { schedulerJobCorrelationBindings } from '../../utils/logger-correlation.js';
import { SSEBroadcaster } from '../infra/sse-broadcaster.js';
import type { NotificationService } from '../notifications/notification-service.js';
import { createScheduleRunId } from '../orchestration/run-projection.js';
import type { IntegrationSecretResolver } from '../secrets/secret-binding-administration.js';
import {
  announceSchedulerJobFailure,
  executeSchedulerJobAttempt,
  type SchedulerExecutionResult,
  TARGETED_JOB_TIMEOUT,
} from './builtin-scheduler-execution.js';
import {
  decideExternalMonitor,
  parseGitHubPullRequestTarget,
  probeGitHubPullRequest,
} from './external-monitor.js';
import {
  becomesOwners,
  JOB_IS_THE_OWNERS_TO_SET,
  JOB_WONT_RUN_REASON,
  type JobOwnership,
  jobOwnerHolds,
} from './job-owner-hold.js';
import type { ScheduledConversationRunner } from './scheduled-conversation-runs.js';
import {
  type AttachedMonitorTrigger,
  createSchedulerLedger,
  type InterruptedRunFinding,
  type InterruptedSchedulerRun,
  type MonitorProbeTerminalAnnouncement,
  type MonitorProbeTerminalAnnouncementOutbox,
  type MonitorTerminal,
  type MonitorTerminalAnnouncementOutbox,
  normalizeMonitorBudget,
  RUN_REQUEST_KEY_RETENTION_MS,
  SCHEDULER_STARTER_CHECK_EVERY_MS,
  SCHEDULER_STARTER_CHECK_JOB_NAME,
  SCHEDULER_STARTER_CHECK_PROMPT,
  type SchedulerAnnouncementClaim,
  type SchedulerAnnouncementOutbox,
  type SchedulerDispatchReceipt,
  type SchedulerLedger,
  type SchedulerReadOutcome,
  type SchedulerStarterReleaseOutcome,
  SchedulerStorageCorruptError,
  SchedulerStorageUnavailableError,
  type SchedulerUnavailable,
  type SchedulerWebhookAdmission,
  type StoredSchedulerJob,
} from './scheduler-ledger.js';

/**
 * "Locked, ask again" and "these bytes are damaged" are different facts and
 * deserve different errors.
 *
 * Before archive#3220 both arrived as `SchedulerStorageUnavailableError`,
 * which the routes map to 503 — an answer that tells an operator to retry a
 * store that retrying cannot fix, and tells the UI the scheduler is merely
 * busy. A corrupt ledger now raises the error that names the damage and the
 * restore command, and falls to 500 because it is not a "come back later".
 */
function storageError(outcome: SchedulerUnavailable): Error {
  return outcome.reason === 'corrupt'
    ? new SchedulerStorageCorruptError()
    : new SchedulerStorageUnavailableError();
}

export class SchedulerJobConflictError extends Error {
  constructor(name: string, message = `Job '${name}' already exists`) {
    super(message);
    this.name = 'SchedulerJobConflictError';
  }
}

/** A request key was sent again for a different request. */
export interface SchedulerProposalCreate {
  readonly id: string;
  readonly key: string;
  readonly personId: string;
  readonly replayOnly: boolean;
}

export class SchedulerRequestKeyReusedError extends Error {
  constructor() {
    super('That request key was already used for a different request.');
    this.name = 'SchedulerRequestKeyReusedError';
  }
}

/**
 * A run key was sent again after the window in which a key is answered with
 * its run. The first press may have started a run, so none is started now.
 */
export class SchedulerRequestKeyExpiredError extends Error {
  constructor() {
    super(
      'That request key is too old to be answered with its run. Check the automation’s runs.',
    );
    this.name = 'SchedulerRequestKeyExpiredError';
  }
}

/** One digest per normalized request: key order and undefined never matter. */
function createRequestFingerprint(request: Record<string, unknown>): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
              .filter(([, entry]) => entry !== undefined)
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([key, entry]) => [key, canonical(entry)]),
          )
        : value;
  return createHash('sha256')
    .update(JSON.stringify(canonical(request)))
    .digest('hex');
}

/** A job only this Station's owner may set up. */
export class SchedulerJobNotOwnersError extends Error {
  constructor() {
    super(JOB_IS_THE_OWNERS_TO_SET);
    this.name = 'SchedulerJobNotOwnersError';
  }
}

/** A job can't be taken over while a run of it is going. */
export class SchedulerJobRunningError extends Error {
  readonly code = SCHEDULER_JOB_RUNNING;
  constructor(name: string) {
    super(`Job '${name}' is running. Take it over when it is done.`);
    this.name = 'SchedulerJobRunningError';
  }
}

export class SchedulerJobNotFoundError extends Error {
  constructor(name: string, message = `Job '${name}' not found`) {
    super(message);
    this.name = 'SchedulerJobNotFoundError';
  }
}

/** A monitor dispatches a Task through its declared Station authority only. */
function assertMonitorAuthority(
  input: Pick<AddJobOpts, 'monitor' | 'retryCount' | 'trustAllTools'>,
): void {
  if (!input.monitor?.projectId?.trim())
    throw new Error('External monitor requires a project');
  if (!input.monitor.agentId.trim())
    throw new Error('External monitor requires a Task Agent');
  if (input.trustAllTools)
    throw new Error('External monitor cannot enable generic tool trust');
  if ((input.retryCount ?? 0) !== 0)
    throw new Error(
      'External monitor owns deterministic adoption and cannot use generic retries',
    );
}

/**
 * A targeted automation's run is a turn in a conversation: its outcome can
 * be indeterminate, and an indeterminate run must never be replayed, so it
 * takes no generic retry. A monitor dispatches a Task, not a turn.
 */
function assertTargetAuthority(
  input: Pick<AddJobOpts, 'monitor' | 'retryCount' | 'createdBy'> & {
    target?: SchedulerAutomationTarget;
  },
): void {
  if (!input.target) return;
  if (input.monitor)
    throw new Error(
      'An automation that runs in a conversation cannot have a monitor',
    );
  if ((input.retryCount ?? 0) !== 0)
    throw new Error(
      'An automation that runs in a conversation cannot retry: a run that may have started is never repeated',
    );
  if (!input.createdBy?.userId)
    throw new Error(
      'An automation that runs in a conversation needs a recorded creator',
    );
  if (
    input.target.kind === 'conversation' &&
    !input.target.conversationId.trim()
  )
    throw new Error('Automation target names no conversation');
  if (input.target.kind === 'dedicated' && !input.target.agent.trim())
    throw new Error('A dedicated automation conversation needs an agent');
}

/** The conversation id of a dedicated target is server-written, never accepted. */
function acceptedTarget(
  target: SchedulerAutomationTarget | undefined,
): SchedulerAutomationTarget | undefined {
  if (target?.kind !== 'dedicated') return target;
  const { conversationId: _serverWritten, ...accepted } = target;
  return accepted;
}

/** One fatigue disable has one bell, whichever process noticed it. */
function fatigueDedupeTag(announcementId: string): string {
  return `scheduler:fatigue:${announcementId}`;
}

/** One terminal fact has one NotificationService identity across every retry. */
function monitorTerminalDedupeTag(id: string): string {
  return `external-monitor:terminal:${id}`;
}

/** Configuration equality is semantic: object key order cannot reset a monitor. */
function canonicalMonitorConfig(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(canonicalMonitorConfig).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalMonitorConfig(record[key])}`,
      )
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Only a source/authority identity starts a new monitor ledger generation. */
function monitorIdentity(value: unknown): string {
  const monitor = value as Record<string, unknown> | null | undefined;
  return canonicalMonitorConfig(
    monitor
      ? {
          target: monitor.target,
          objective: monitor.objective,
          projectId: monitor.projectId,
          agentId: monitor.agentId,
        }
      : null,
  );
}

function monitorBusyMessage(target: string): string {
  return `Job '${target}' has a monitor task whose outcome is still authoritative; observe or resolve it before changing, restarting, or removing the monitor`;
}

const PROJECT_JOB_EXCLUSIVE_MESSAGE =
  'A Project job runs as a Task in its Project; it cannot also run in a chat or a monitor';

/** Health window: a tick older than this marks the scheduler unhealthy. */
const HEALTH_WINDOW_MS = 120_000;

/** Spread for the re-sweep, so two Stations do not wake on the same tick. */
const OWED_ANNOUNCEMENT_RETRY_JITTER_MS = 500;

// ── Provider ──

/**
 * The scheduler's execution seam.  A receipt exists before this Adapter is
 * invoked, so scheduled work is attributable without pretending it is an
 * interactive `/chat` request.  Unattended tool calls retain the runtime's
 * fail-closed no-approval-channel policy.
 */
export type ScheduledTurnOutcome =
  | { kind: 'completed'; output: string }
  /** The turn ran and ended in failure (targeted runs only). */
  | {
      kind: 'failed';
      error: string;
      failureCode?: SchedulerLogEntry['failureCode'];
    }
  | {
      kind: 'definitely-not-invoked';
      error: string;
      failureCode?: SchedulerLogEntry['failureCode'];
    }
  /** Taken out of its chat's queue before it was sent (targeted runs only). */
  | {
      kind: 'skipped';
      error: string;
      skipped: NonNullable<SchedulerLogEntry['skipped']>;
    }
  | {
      kind: 'indeterminate';
      error: string;
      /** Station is stopping under it: see `SchedulerLogEntry.interrupted`. */
      interrupted?: SchedulerLogEntry['interrupted'];
    };

export interface ScheduledTurnAdapter {
  invoke(input: {
    agentSlug: string;
    prompt: string;
    receipt: Pick<
      SchedulerDispatchReceipt,
      'id' | 'jobId' | 'job' | 'startedAt' | 'manual' | 'missedCount'
    >;
    approval: 'unattended-deny';
    principal: Readonly<{
      kind: 'scheduled-job';
      jobId: string;
      runId: string;
    }>;
    signal: AbortSignal;
  }): Promise<ScheduledTurnOutcome>;
}

/** #5070: a Project job's run: a Task in that Project, not a bare turn. */
export interface ScheduledProjectRunner {
  invoke(
    input: Parameters<ScheduledTurnAdapter['invoke']>[0] & {
      projectId: string;
      jobName: string;
      /**
       * What people call the job, from the claimed receipt: the Task title
       * and its run summaries say it.
       */
      jobLabel: string;
      /**
       * #5126: who the run acts as, the claimed job's recorded creator.
       * `undefined`: the job has no owner and must not start a Task.
       */
      createdBy: SchedulerAutomationCreator | undefined;
      /** The Task's chat, once there is one; the run's turn goes there. */
      onConversation?(conversationId: string): void;
    },
  ): Promise<ScheduledTurnOutcome>;
}

/** #5069: one read per claim of which Projects hold their schedules. */
export interface ScheduledProjectHold {
  /** One catalog read per claim or list, including chat workspace holds. */
  snapshot(): {
    ids: ReadonlySet<string>;
    heldIds: ReadonlySet<string>;
    heldSlugs: ReadonlySet<string>;
  };
  /** Whether a Project with this id exists on this Station. */
  projectExists(projectId: string): boolean;
  /**
   * Whether Project runs may start now (the `project-schedules` preview).
   * Absent: they may. Off holds every Project job.
   */
  projectRunsEnabled?(): boolean;
}

/** Project schedules use the same decision for claiming work and displaying it. */
function projectScheduleHolds(hold: ScheduledProjectHold) {
  try {
    const { ids, heldIds, heldSlugs } = hold.snapshot();
    const enabled = hold.projectRunsEnabled?.() ?? true;
    return {
      reason(id: string): SchedulerJob['projectHold'] {
        if (!ids.has(id)) return 'unavailable';
        if (!enabled) return 'preview-off';
        return heldIds.has(id) ? 'paused-or-archived' : undefined;
      },
      holdsWorkspace: (slug: string) => heldSlugs.has(slug),
    };
  } catch {
    // An unreadable catalog holds Project work. Other jobs remain usable.
    return { reason: () => 'unavailable' as const, holdsWorkspace: () => true };
  }
}

export interface InterruptedRunFollower {
  /** Settles once this start has recorded which turns the restart cut off. */
  readonly recovered: Promise<unknown>;
  /** What a run's chat says about it now; undefined for nothing yet. */
  read(run: InterruptedSchedulerRun): InterruptedRunFinding | undefined;
  /** Tells that some chat's turn started or ended. */
  onTurnChanged(listener: () => void): () => void;
}

export interface BuiltinSchedulerOptions {
  logger?: Logger;
  ledger?: SchedulerLedger;
  turnAdapter: ScheduledTurnAdapter;
  /**
   * #2377 slice D: on a personal Station only, the operator, recorded once
   * (a one-time ledger migration settled at every Station's first start) as
   * the owner of every stored job that had none, i.e. those created before
   * owners were recorded. Absent on shared and hosted Stations, where such a
   * job keeps no owner and runs without Station tools (`ownerNeeded`), and
   * the migration is settled without backfilling, so a later switch to
   * personal never hands newer ownerless jobs to the operator.
   */
  personalJobOwner?: SchedulerAutomationCreator;
  /**
   * Runs jobs that target a conversation (any engine). Absent: such a job
   * fails without invoking anything (hosted, or no inbox).
   */
  conversationRuns?: ScheduledConversationRunner;
  jobRefusal?(job: StoredSchedulerJob): string | undefined;
  /**
   * Follows runs a Station restart cut off to what became of them in their
   * chats. Reads only; no run is ever started again from here. Absent: such a
   * run stays recorded as interrupted.
   */
  interruptedRuns?: InterruptedRunFollower;
  /**
   * Whose automations run (`job-owner-hold.ts`). Absent: everybody's, as on a
   * hosted Station, which has no single owner.
   */
  jobOwnership?: JobOwnership;
  notificationService?: NotificationService | null;
  integrationSecretResolver?: IntegrationSecretResolver;
  onActionableMonitor?: (input: {
    jobName: string;
    /** What people call the job: its display name, else its slug. */
    jobLabel: string;
    jobId: string;
    fingerprint: string;
    triggerId: string;
    projectId: string;
    agentId: string;
    prompt: string;
    /** Who set the job up; one held for its owner never gets here. */
    createdBy: SchedulerAutomationCreator | undefined;
    principal: { kind: 'scheduled-job'; jobId: string; runId: string };
    /** Private execution authority, always fully materialized by the scheduler. */
    monitor: Readonly<{
      signal: AbortSignal;
      deadlineAt: number;
      maxCompletedTurns: number;
      maxTokens: number;
      onInitialTurnStarted: (task: {
        taskId: string;
        sessionId: string;
        turnId: string;
      }) => void;
    }>;
  }) => Promise<{
    task: { taskId: string; sessionId?: string; turnId?: string };
    outcome:
      | 'definitely-not-started'
      | 'started'
      | 'adopted'
      | 'terminal'
      | 'contended'
      /** A provider request may have crossed the remote boundary. Keep the reservation. */
      | 'possible-start';
  }>;
  /** Supplies authoritative Task terminal receipts on boot and each tick. */
  readMonitorTerminals?: (
    triggers: readonly AttachedMonitorTrigger[],
  ) => Promise<readonly MonitorTerminal[]>;
  /** Stops a live Task once its exact observed usage reaches its reservation. */
  enforceMonitorLimits?: (
    triggers: readonly AttachedMonitorTrigger[],
  ) => Promise<readonly MonitorTerminal[]>;
  /** Re-arms the monitor-only turn observer for persisted running Tasks. */
  adoptMonitorTasks?: (input: {
    triggers: readonly AttachedMonitorTrigger[];
    signal: AbortSignal;
    onInitialTurnStarted: (
      triggerId: string,
      task: { taskId: string; sessionId: string; turnId: string },
    ) => void;
  }) => void;
  onMonitorTerminal?: (triggerId: string) => void;
  /** Releases server-only monitor observers when the scheduler is disposed. */
  disposeMonitorTasks?: () => void;
  /**
   * #5070: runs a Project job (`SchedulerJob.projectId`) as a new Task in
   * its Project. Absent (hosted, tests): such a job cannot be created.
   */
  projectRuns?: ScheduledProjectRunner;
  /**
   * #5069: whether a Project's work is held (paused, archived or gone). A
   * held Project's jobs are left unclaimed and refuse a manual run. Absent:
   * nothing is held.
   */
  projectHold?: ScheduledProjectHold;
  /**
   * Automation polling (`github-poll`) rides this scheduler's minute tick and
   * has no timer of its own. At most one poll is in flight; `stop()` aborts
   * it, waits for it, then closes the poller and waits for that close. Work
   * a poller runs on its own single flight (Task tracker follow-ups) is
   * stopped and awaited by its `close()`, not by the poll.
   */
  automationPoller?: {
    poll(input: { now: number; signal: AbortSignal }): Promise<unknown>;
    close(): void | Promise<void>;
  };
}

const STARTER_SCHEDULED_CHECK_JOB_NAME = SCHEDULER_STARTER_CHECK_JOB_NAME;

export interface PreparedStarterScheduledRun {
  readonly replayed: boolean;
  readonly completion: 'running' | 'completed' | 'failed' | 'indeterminate';
  readonly reference: {
    readonly kind: 'receipt';
    readonly owner: 'scheduler-run';
    readonly id: string;
  };
  readonly receipt: SchedulerManualRunReceipt;
  readonly activate?: () => Promise<SchedulerManualRunReceipt>;
  readonly releaseUnstarted?: () => SchedulerStarterReleaseOutcome;
}

export type StarterScheduledCheckPrepareCode =
  | 'busy'
  | 'capacity'
  | 'collision'
  | 'corrupt'
  | 'invalid'
  | 'unavailable';

export class StarterScheduledCheckPrepareError extends Error {
  constructor(
    readonly code: StarterScheduledCheckPrepareCode,
    readonly retrySafe: boolean,
    message: string,
  ) {
    super(message);
    this.name = 'StarterScheduledCheckPrepareError';
  }
}

export class BuiltinScheduler implements ISchedulerProvider {
  readonly id = 'built-in';
  readonly displayName = 'Built-in Scheduler';
  /** `request-key-replay`: a create or a manual run sent again under its request key is answered with the first. */
  readonly capabilities: SchedulerCapability[] = [
    'request-key-replay',
    'create-paused',
    'proposal-approval-replay',
  ];
  /** A manual run's key is answered with its run for this long. */
  readonly requestKeyReplayMs = RUN_REQUEST_KEY_RETENTION_MS;

  private timer: ReturnType<typeof setInterval> | null = null;
  private oneShotTimer?: ReturnType<typeof setTimeout>;
  private oneShotAt = Infinity;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private runningJobs = new Map<string, Promise<void>>();
  /** Invocation permits, intentionally narrower than whole retry lifecycles. */
  private activeInvocations = new Set<string>();
  /** Targeted runs between claim and hand-off (`maxConcurrentConversationHandoffs`). */
  private activeConversationHandoffs = new Set<string>();
  private invocationCapacityWaiters = new Set<{
    invocationId: string;
    resolve: (release: (() => void) | undefined) => void;
    abort: () => void;
  }>();
  private sse = new SSEBroadcaster();
  private readonly notificationService: NotificationService | null;
  private readonly ledger: SchedulerLedger;
  private readonly announcementOutbox: SchedulerAnnouncementOutbox;
  private readonly monitorTerminalOutbox: MonitorTerminalAnnouncementOutbox;
  private readonly monitorProbeTerminalOutbox: MonitorProbeTerminalAnnouncementOutbox;
  private readonly fatigueOutbox: MonitorProbeTerminalAnnouncementOutbox;
  /** Failed runs this scheduler already announced (the outbox's fast path). */
  private readonly announcedRunIds = new Set<string>();
  /** In-flight announcements, so `stop()` cannot outrun the bell. */
  private pendingAnnouncements = new Set<Promise<void>>();
  /** At most one armed re-sweep for a run another claimant still holds. */
  private owedAnnouncementRetry: ReturnType<typeof setTimeout> | null = null;
  private lastTickAt = 0;
  /** Set by the watchdog, never by a clock alone: a computer that wakes is fine. */
  private standsStill = false;
  private stopping = false;
  private closed = false;
  private readonly stopController = new AbortController();
  private monitorDeadlineTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private reconcilingMonitorTerminals = false;
  /** Which chats' records can be trusted yet, and whether any is waited for. */
  private interruptionsRecorded = false;
  private mayHaveInterruptedRuns = true;
  private stopFollowingTurns: (() => void) | undefined;
  private automationPoll: Promise<void> | null = null;

  constructor(private readonly options: BuiltinSchedulerOptions) {
    this.notificationService = options.notificationService ?? null;
    this.ledger =
      options.ledger ??
      createSchedulerLedger({
        // A run this process abandoned by dying is still a failed run on the
        // Schedule page. Nothing is executing when reconciliation writes it,
        // so the ledger reports it here and it takes the same route to the
        // user as an invocation failure.
        onAbandonedRun: (entry) => {
          this.mayHaveInterruptedRuns = true;
          this.options.logger?.warn(
            'Scheduler process stopped after this run was claimed; it is not started again',
            { jobId: entry.jobId, runId: entry.id },
          );
          return this.announceFailedRun(entry);
        },
        // One unreadable job record no longer stops every other job's tick,
        // so it must be said once rather than vanish from the schedule.
        onQuarantinedJob: (job) =>
          this.options.logger?.error(
            'Scheduler job record is unreadable; it will not run until it is repaired or removed',
            {
              jobId: job.jobId,
              revision: job.revision,
            },
          ),
      });
    try {
      const backfilled = this.ledger.backfillJobOwners(
        options.personalJobOwner,
      );
      if (backfilled > 0)
        this.options.logger?.info(
          'Recorded the operator as owner of older jobs',
          {
            count: backfilled,
          },
        );
    } catch (error) {
      // A ledger that cannot be written reports itself on its next read.
      this.options.logger?.warn('Could not record owners of older jobs', {
        error,
      });
    }
    this.announcementOutbox = this.ledger.announcementOutbox();
    this.monitorTerminalOutbox =
      this.ledger.monitorTerminalAnnouncementOutbox();
    this.monitorProbeTerminalOutbox =
      this.ledger.monitorProbeTerminalAnnouncementOutbox();
    this.fatigueOutbox = this.ledger.fatigueAnnouncementOutbox();
  }

  start() {
    if (this.stopping || this.closed) {
      throw new Error('Scheduler has been stopped and cannot be restarted');
    }
    if (this.timer) return;
    void this.reconcileExternalMonitorTerminals();
    this.sweepOwedMonitorTerminalAnnouncements();
    this.sweepOwedMonitorProbeTerminalAnnouncements();
    // Before anything else this boot does: say what the last one could not.
    // A failure is written durably and announced afterwards, so a process
    // that dies in between leaves a Failed row nobody was ever told about —
    // and the in-memory buffer that carried it is gone with the process.
    this.sweepOwedFailureAnnouncements();
    // A disable or its bell a crash cut short is finished before anything runs.
    void this.trackAnnouncement(this.reconcileFatigue());
    this.timer = setInterval(() => this.tick(), 60_000);
    this.watchdog = setInterval(() => this.checkHealth(), HEALTH_WINDOW_MS);
    schedulerHealthy.addCallback((obs) => {
      const age = this.lastTickAt ? Date.now() - this.lastTickAt : null;
      obs.observe(
        this.timer !== null && (age === null || age < HEALTH_WINDOW_MS) ? 1 : 0,
      );
    });
    this.tick();
    this.followInterruptedRuns();
  }

  async stop() {
    this.stopping = true;
    this.stopFollowingTurns?.();
    this.stopFollowingTurns = undefined;
    clearTimeout(this.oneShotTimer);
    this.stopController.abort(new Error('Scheduler is stopping'));
    for (const timer of this.monitorDeadlineTimers.values())
      clearTimeout(timer);
    this.monitorDeadlineTimers.clear();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    if (this.owedAnnouncementRetry) {
      clearTimeout(this.owedAnnouncementRetry);
      this.owedAnnouncementRetry = null;
    }
    await Promise.all(this.runningJobs.values());
    await Promise.all(this.pendingAnnouncements);
    await this.automationPoll;
    await this.options.automationPoller?.close();
    if (!this.closed) {
      this.closed = true;
      this.ledger.close();
    }
    this.options.disposeMonitorTasks?.();
  }

  /**
   * The one call this class makes to announce a run the ledger recorded as
   * failed — the dead-owner listener and the boot sweep both go through it,
   * so the event, the notification and the durable stamp cannot drift apart
   * between them.
   */
  private announceFailedRun(entry: SchedulerLogEntry): Promise<void> {
    return this.trackAnnouncement(
      announceSchedulerJobFailure({
        job: entry.job,
        label: this.jobLabels().get(entry.job),
        id: entry.id,
        error: entry.error ?? 'Failed without a recorded reason',
        interrupted: entry.interrupted !== undefined,
        broadcast: (event) => this.broadcast(event),
        notificationService: this.notificationService,
        outbox: this.announcementOutbox,
        announcedRunIds: this.announcedRunIds,
      }),
    );
  }

  private followInterruptedRuns(): void {
    const follower = this.options.interruptedRuns;
    if (!follower) return;
    this.stopFollowingTurns = follower.onTurnChanged(() =>
      // After the event's own writes, and never inside its publication.
      setImmediate(() => this.settleInterruptedRuns()),
    );
    void follower.recovered
      .then(() => {
        this.interruptionsRecorded = true;
        this.settleInterruptedRuns();
      })
      .catch((error) =>
        this.options.logger?.warn(
          'Interrupted automation runs could not be looked after',
          { error: errorMessage(error) },
        ),
      );
  }

  /**
   * The chats that stand cut off by a run of this job, and by nothing newer: a
   * turn somebody started there since is not the job's.
   */
  chatsCutOffBy(jobId: string): string[] {
    const follower = this.options.interruptedRuns;
    const runs = follower && this.ledger.interruptedRuns();
    if (runs?.kind !== 'available') return [];
    return [
      ...new Set(
        runs.value.flatMap((run) => {
          if (run.jobId !== jobId) return [];
          const finding = follower!.read(run);
          return finding?.kind === 'interrupted' && finding.isChatsLatest
            ? [run.conversationId]
            : [];
        }),
      ),
    ];
  }

  /**
   * Gives each run a restart cut off the result its chat has for it by now.
   * Costs nothing while no run is recorded as interrupted.
   */
  private settleInterruptedRuns(): void {
    const follower = this.options.interruptedRuns;
    if (
      !follower ||
      !this.interruptionsRecorded ||
      !this.mayHaveInterruptedRuns ||
      this.stopping ||
      this.closed
    )
      return;
    const runs = this.ledger.interruptedRuns();
    if (runs.kind !== 'available') return;
    this.mayHaveInterruptedRuns = runs.value.length > 0;
    let failed = false;
    for (const run of runs.value) {
      try {
        const finding = follower.read(run);
        if (!finding) continue;
        const changed = this.ledger.resolveInterruptedRun(run.id, finding);
        if (changed.kind !== 'available' || !changed.value) continue;
        failed ||= finding.kind === 'failed' || finding.kind === 'unknown';
        if (finding.kind === 'failed' && finding.neverSent)
          void this.announceFailedRun(changed.value);
        else
          this.observe(() =>
            this.broadcast({
              event: 'job.interrupted',
              job: run.jobName,
              provider: this.id,
              id: run.id,
            }),
          );
      } catch (error) {
        this.options.logger?.warn('An interrupted run could not be read', {
          runId: run.id,
          error: errorMessage(error),
        });
      }
    }
    if (failed) void this.trackAnnouncement(this.reconcileFatigue());
  }

  /**
   * An announcement now completes only when a notification for it is durable,
   * and two of its callers cannot await it: the ledger's dead-owner listener
   * is synchronous, and `start()` is not async. Tracking them here is what
   * keeps `stop()` honest — a scheduler that stopped while an announcement
   * was still deciding would report shutdown before the bell had the failure.
   */
  private trackAnnouncement(announcement: Promise<void>): Promise<void> {
    const settled = announcement.catch(() => undefined);
    this.pendingAnnouncements.add(settled);
    void settled.finally(() => this.pendingAnnouncements.delete(settled));
    return settled;
  }

  /**
   * Drain the durable outbox. Everything it returns is a failure that is
   * durable and unannounced; announcing stamps it, so a later sweep over the
   * same store announces nothing again. Runs older than the ledger's
   * retention window are stamped as skipped rather than delivered, so a
   * Station that was off for a long time does not open with a wall of stale
   * notifications.
   *
   * Sweeping ONCE at start is not enough. The ordinary crash-recovery path is
   * a Station that died mid-announcement and came back seconds later — well
   * inside the dead claimant's 60s lease — where every owed row reads as
   * leased-elsewhere and this sweep announces nothing. Without a second look
   * that failure stays silent for the whole life of the restarted process.
   * So when the ledger reports a live lease, arm exactly ONE follow-up sweep
   * for just after it expires; that sweep arms another only if leases are
   * still held. It is a bounded chain, not a poll: a store with nothing
   * leased schedules nothing at all.
   */
  private sweepOwedFailureAnnouncements(): void {
    if (this.stopping || this.closed) return;
    const owed = this.ledger.owedFailureAnnouncements(Date.now());
    if (owed.kind === 'unavailable') {
      // Nothing is lost: the rows stay owed and the next sweep tries again.
      this.options.logger?.warn(
        'Scheduler could not read unannounced job failures at startup',
        { reason: owed.reason },
      );
      return;
    }
    for (const entry of owed.value.entries) {
      this.observe(() => void this.announceFailedRun(entry));
    }
    if (owed.value.retryAtMs !== undefined) {
      this.scheduleOwedAnnouncementRetry(owed.value.retryAtMs);
    }
  }

  /**
   * One pending re-sweep at a time, just past the earliest lease expiry.
   *
   * The jitter matters when two Stations share a home: without it both wake
   * at the same millisecond, race for the same claim, and the loser arms
   * another timer for the same instant. A small spread makes one of them win
   * outright.
   */
  private scheduleOwedAnnouncementRetry(retryAtMs: number): void {
    if (this.stopping || this.closed || this.owedAnnouncementRetry) return;
    const delayMs =
      Math.max(0, retryAtMs - Date.now()) +
      1 +
      Math.floor(Math.random() * OWED_ANNOUNCEMENT_RETRY_JITTER_MS);
    this.owedAnnouncementRetry = setTimeout(() => {
      this.owedAnnouncementRetry = null;
      this.observe(() => this.sweepOwedFailureAnnouncements());
    }, delayMs);
    // A pending retry must not be a reason for the process to stay alive.
    this.owedAnnouncementRetry.unref?.();
  }

  private trackJob(runId: string): () => void {
    let resolve: () => void;
    const p = new Promise<void>((r) => {
      resolve = r;
    });
    this.runningJobs.set(runId, p);
    return () => {
      this.runningJobs.delete(runId);
      resolve!();
    };
  }

  /** A conversation hand-off permit; released once, with no waiters. */
  private trackConversationHandoff(id: string): () => void {
    this.activeConversationHandoffs.add(id);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeConversationHandoffs.delete(id);
    };
  }

  /**
   * Runs doing the scheduler's own work now. One waiting for a permit is not
   * running, and one handed to a chat is that chat's work from then on, so a
   * chat that stops for a person's answer is not counted here.
   */
  countRunning(): number {
    return this.activeInvocations.size + this.activeConversationHandoffs.size;
  }

  private trackInvocation(invocationId: string): () => void {
    this.activeInvocations.add(invocationId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeInvocations.delete(invocationId);
      this.drainInvocationCapacityWaiters();
    };
  }

  /**
   * FIFO handoff is synchronous: a released slot is inserted into
   * `activeInvocations` before its waiter Promise resolves. Another waiter can
   * therefore never observe or claim the same slot. Shutdown removes queued
   * waiters without claiming; a waiter already handed a release capability is
   * covered by `executeJob`'s `finally`, even if shutdown wins the next turn.
   */
  private drainInvocationCapacityWaiters(): void {
    while (
      !this.stopping &&
      this.activeInvocations.size < SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs
    ) {
      const waiter = this.invocationCapacityWaiters.values().next().value;
      if (!waiter) return;
      this.invocationCapacityWaiters.delete(waiter);
      this.stopController.signal.removeEventListener('abort', waiter.abort);
      waiter.resolve(this.trackInvocation(waiter.invocationId));
    }
  }

  /**
   * Retried/recovered receipts retain durable ownership while waiting. They
   * must not be deleted and reclaimed as attempt 1, so they wait for a permit
   * in memory and wake on either a release or scheduler shutdown. There is no
   * wall-clock bound: timing out would abandon the one durable retry claim and
   * weaken a proved-not-invoked result to indeterminate. Process shutdown is
   * the explicit abort bound.
   */
  private async waitForInvocationCapacity(
    invocationId: string,
  ): Promise<(() => void) | undefined> {
    if (this.stopping) return undefined;
    if (
      this.invocationCapacityWaiters.size === 0 &&
      this.activeInvocations.size < SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs
    ) {
      return this.trackInvocation(invocationId);
    }
    return new Promise<(() => void) | undefined>((resolve) => {
      const waiter: {
        invocationId: string;
        resolve: (release: (() => void) | undefined) => void;
        abort: () => void;
      } = {
        invocationId,
        resolve,
        abort: () => {
          this.invocationCapacityWaiters.delete(waiter);
          resolve(undefined);
        },
      };
      this.invocationCapacityWaiters.add(waiter);
      this.stopController.signal.addEventListener('abort', waiter.abort, {
        once: true,
      });
      // This closes the check/enqueue race and also serves capacity that was
      // already free while an earlier FIFO waiter was being installed.
      this.drainInvocationCapacityWaiters();
    });
  }

  /** Replays terminal Task bells left owed by a crash or a refused queue. */
  private sweepOwedMonitorTerminalAnnouncements(): void {
    if (this.stopping || this.closed) return;
    const owed = this.ledger.owedMonitorTerminalAnnouncements();
    if (owed.kind !== 'available') return;
    const views = this.ledger.listViews();
    if (views.kind !== 'available') return;
    for (const terminal of owed.value) {
      const job = views.value.find(
        (view) => view.unattendedPrincipal?.jobId === terminal.monitorId,
      );
      if (job) this.announceMonitorTerminal(job, terminal.triggerId);
    }
  }

  private sweepOwedMonitorProbeTerminalAnnouncements(): void {
    if (this.stopping || this.closed) return;
    const owed = this.ledger.owedMonitorProbeTerminalAnnouncements();
    if (owed.kind !== 'available') return;
    for (const announcement of owed.value)
      this.announceMonitorProbeTerminal(announcement);
  }

  private announceMonitorTerminal(job: SchedulerJob, triggerId: string): void {
    void this.announceOwedNotification({
      id: triggerId,
      jobName: job.name,
      category: 'external-monitor',
      title: 'Monitor terminal result',
      body: 'Monitor task reached a terminal result; restart to resume.',
      dedupeTag: monitorTerminalDedupeTag(triggerId),
      outbox: this.monitorTerminalOutbox,
    });
  }

  private announceMonitorProbeTerminal(
    announcement: MonitorProbeTerminalAnnouncement,
  ): void {
    const title =
      announcement.outcome === 'unauthorized'
        ? 'Monitor authorization required'
        : announcement.outcome === 'budget-exhausted'
          ? 'Monitor budget exhausted'
          : 'Monitor complete';
    void this.announceOwedNotification({
      id: announcement.id,
      jobName: announcement.jobName,
      category: 'external-monitor',
      title,
      body: announcement.detail,
      dedupeTag: monitorTerminalDedupeTag(announcement.id),
      outbox: this.monitorProbeTerminalOutbox,
    });
  }

  /**
   * Task and probe terminal outcomes, and fatigue disables, use the same
   * delivery protocol for a durably owed notification. The ledger claim
   * protects concurrent schedulers; NotificationService's stable tag
   * protects the crash-after-write-before-mark window.
   */
  private announceOwedNotification(input: {
    id: string;
    jobName: string;
    /** The occurrence it followed, for a reader who may open its run. */
    occurrenceId?: string;
    failureCode?: SchedulerLogEntry['failureCode'];
    category: 'external-monitor' | 'job-failure';
    title: string;
    body: string;
    dedupeTag: string;
    outbox: {
      claim(id: string): SchedulerAnnouncementClaim;
      release(id: string, token: string): void;
      markDelivered(id: string, token: string): void;
    };
  }): Promise<void> {
    const claim = input.outbox.claim(input.id);
    // Unknown storage is not a delivery lease. Announcing on it would create
    // an unbounded duplicate bell on every cadence; leave the durable row
    // owed for a later successful claim instead.
    if (claim.kind !== 'claimed') return Promise.resolve();
    const token = claim.token;
    const delivered = new Promise<boolean>((resolve) => {
      if (!this.notificationService) return resolve(false);
      const admitted = this.notificationService.dispatch(
        'external-monitor-terminal',
        async () => {
          try {
            await this.notificationService!.schedule(
              'scheduler',
              {
                category: input.category,
                title: input.title,
                body: input.body,
                priority: 'high',
                // Exactly one owed outcome has exactly one bell identity.
                dedupeTag: input.dedupeTag,
                actions: [{ id: 'view-scheduler', label: 'View automation' }],
                metadata: {
                  jobName: input.jobName,
                  ...(input.occurrenceId ? { runId: input.occurrenceId } : {}),
                  ...(input.failureCode
                    ? { failureCode: input.failureCode }
                    : {}),
                  link: `/automations?job=${encodeURIComponent(input.jobName)}`,
                },
              },
              // Pausing itself is the last word on the failures before it.
              ...(input.occurrenceId
                ? [{ endsEarlierWithSame: 'jobName' }]
                : []),
            );
            resolve(true);
          } catch (error) {
            resolve(false);
            throw error;
          }
        },
      );
      if (!admitted) resolve(false);
    });
    return this.trackAnnouncement(
      delivered.then((persisted) => {
        if (persisted) input.outbox.markDelivered(input.id, token);
        else input.outbox.release(input.id, token);
      }),
    );
  }

  private tick() {
    if (this.stopping || this.closed) return;
    void this.reconcileExternalMonitorTerminals();
    this.sweepOwedMonitorTerminalAnnouncements();
    this.sweepOwedMonitorProbeTerminalAnnouncements();
    // Before claiming: a job another process left over the threshold is
    // disabled now (synchronously, in the ledger) rather than run again.
    void this.trackAnnouncement(this.reconcileFatigue());
    // Independent of scheduler storage: an unreadable job ledger must not
    // stop Automation sources from being observed.
    this.pollAutomations();
    this.dispatchDue(false);
    this.settleInterruptedRuns();
  }

  // One timer covers the next minute. The regular tick also covers clock
  // changes, writes by other processes, held jobs and unavailable storage.
  // A wakeup is only a hint. The ledger still authorizes every invocation.
  private armOneShot(after: number) {
    if (!this.timer || this.stopping) return;
    const jobs = this.ledger.list();
    if (jobs.kind !== 'available') return;
    let next = Infinity;
    for (const job of jobs.value) {
      if (
        !job.enabled ||
        job.lastRunMs !== undefined ||
        job.schedule?.kind !== 'at'
      )
        continue;
      const time = job.schedule.timeMs;
      if (time > after && time <= after + 60_000) next = Math.min(next, time);
    }
    this.scheduleWake(next);
  }

  private scheduleWake(next: number) {
    if (
      !this.timer ||
      this.stopping ||
      next >= this.oneShotAt ||
      next > Date.now() + 60_000
    )
      return;
    clearTimeout(this.oneShotTimer);
    this.oneShotAt = next;
    this.oneShotTimer = setTimeout(
      () => {
        this.oneShotAt = Infinity;
        if (this.stopping || this.closed) return;
        void this.trackAnnouncement(this.reconcileFatigue());
        this.dispatchDue(true);
      },
      Math.max(1, Math.ceil(next - Date.now())),
    );
  }

  private dispatchDue(onlyOneShot: boolean) {
    const now = Date.now();
    let receipts: SchedulerDispatchReceipt[];
    this.adoptOwnersJobs();
    try {
      const held = this.heldJobPredicate();
      receipts = this.requireRead(
        this.ledger.claimDue(
          now,
          onlyOneShot
            ? (job) => job.schedule?.kind !== 'at' || Boolean(held?.(job))
            : held,
        ),
      );
    } catch (error) {
      // Damage and contention used to produce the identical line, once a
      // minute, forever. The first is an incident — nothing this scheduler is
      // configured to run will run again until the store is restored — and
      // the log has to say so rather than reporting it as a busy moment.
      if (error instanceof SchedulerStorageCorruptError) {
        this.options.logger?.error(
          'Scheduler storage is corrupt; no scheduled job will run until it is restored',
          { error: error.message },
        );
      } else {
        this.options.logger?.warn('Scheduler storage unavailable during tick', {
          errorClass: 'SchedulerStorageUnavailable',
        });
      }
      return;
    }
    if (!onlyOneShot) {
      this.lastTickAt = Date.now();
      this.standsStill = false;
    }
    for (const receipt of receipts) this.executeInBackground(receipt);
    this.armOneShot(now);
  }

  private executeInBackground(receipt: SchedulerDispatchReceipt): void {
    void this.executeJob(receipt).catch(() =>
      this.observe(() =>
        this.options.logger?.warn('Scheduler execution lifecycle failed', {
          jobId: receipt.jobId,
          runId: receipt.id,
          targetKind: receipt.job.target?.kind ?? 'untargeted',
          errorClass: 'SchedulerExecutionError',
        }),
      ),
    );
  }

  /** Single-flight: a slow poll is never overlapped by the next tick's. */
  private pollAutomations(): void {
    const poller = this.options.automationPoller;
    if (!poller || this.automationPoll) return;
    this.automationPoll = poller
      .poll({ now: Date.now(), signal: this.stopController.signal })
      .then(
        () => undefined,
        (error) => {
          this.options.logger?.warn('Automation poll failed', {
            error: errorMessage(error),
          });
        },
      )
      .finally(() => {
        this.automationPoll = null;
      });
  }

  /**
   * Task terminal truth may arrive while this process is alive or be waiting
   * in the Task graph when it boots again. Both paths use one receipt fold;
   * an unreadable/missing usage receipt remains unknown and is fenced by the
   * ledger rather than becoming a free retry.
   */
  private async reconcileExternalMonitorTerminals(): Promise<void> {
    if (this.reconcilingMonitorTerminals || !this.options.readMonitorTerminals)
      return;
    this.reconcilingMonitorTerminals = true;
    try {
      const active = this.ledger.activeMonitorTriggers();
      if (active.kind !== 'available' || active.value.length === 0) return;
      this.options.adoptMonitorTasks?.({
        triggers: active.value,
        signal: this.stopController.signal,
        onInitialTurnStarted: (triggerId, task) => {
          const attached = this.ledger.attachMonitorTask({ triggerId, task });
          if (attached.kind !== 'applied')
            this.ledger.settleMonitorTrigger({
              triggerId,
              terminal: 'indeterminate',
            });
        },
      });
      // Durable Task terminal truth wins over a sampled live limit. A task
      // that completed its allowed final turn between samples is success,
      // never an indeterminate limit fence (the default one-turn monitor
      // depends on this ordering).
      const terminalReceipts = await this.options.readMonitorTerminals(
        active.value,
      );
      const terminalIds = new Set(
        terminalReceipts.map((terminal) => terminal.triggerId),
      );
      const fenced = this.options.enforceMonitorLimits
        ? await this.options.enforceMonitorLimits(
            active.value.filter((entry) => !terminalIds.has(entry.triggerId)),
          )
        : [];
      const terminals = [...terminalReceipts, ...fenced];
      const settled = this.ledger.reconcileMonitorTerminals({ terminals });
      if (settled.kind === 'unavailable')
        this.options.logger?.warn(
          'Monitor terminal accounting is unavailable',
          {
            reason: settled.reason,
          },
        );
      if (settled.kind !== 'available') return;
      const byTrigger = new Map(
        active.value.map((entry) => [entry.triggerId, entry]),
      );
      const views = this.ledger.listViews();
      if (views.kind !== 'available') return;
      for (const terminal of terminals) {
        this.clearMonitorDeadline(terminal.triggerId);
        this.options.onMonitorTerminal?.(terminal.triggerId);
        const trigger = byTrigger.get(terminal.triggerId);
        if (!trigger) continue;
        // `attachMonitorTask` commits before the UI projection. A crash in
        // that gap must still fold the exact terminal receipt into the owning
        // job immediately; task-id lookup only worked after another probe.
        const job = views.value.find(
          (entry) => entry.unattendedPrincipal?.jobId === trigger.monitorId,
        );
        if (!job) continue;
        if (job.monitorState?.lastOutcome !== 'terminal') {
          const update = this.ledger.update(job.name, {
            monitorState: {
              ...job.monitorState,
              lastOutcome: 'terminal',
              nextAction:
                'Monitor task reached a terminal result; restart to resume.',
              usageKnown: terminal.usage !== undefined,
            },
          });
          if (update.kind !== 'updated') continue;
          this.broadcast({
            event: 'monitor.terminal',
            job: job.name,
            provider: this.id,
            id: terminal.triggerId,
            monitorOutcome: 'terminal',
          });
        }
        this.announceMonitorTerminal(job, terminal.triggerId);
      }
    } catch {
      this.options.logger?.warn('Monitor terminal reconciliation failed', {
        errorClass: 'MonitorReconciliationError',
      });
    } finally {
      this.reconcilingMonitorTerminals = false;
    }
  }

  /**
   * #5069: one read of the held Projects for this claim. A Project job is
   * held while its Project is paused, archived or missing; an automation
   * that starts its chat in a held Project is held too. A chat-targeted
   * automation is not resolved here: the held Project refuses its turn.
   */
  private heldJobPredicate():
    | ((job: StoredSchedulerJob) => boolean)
    | undefined {
    const hold = this.options.projectHold;
    const refused = this.jobRefusal();
    if (!hold) return refused && ((job) => refused(job) !== undefined);
    const projects = projectScheduleHolds(hold);
    return (job) => {
      if (refused?.(job) !== undefined) return true;
      if (job.projectId) return projects.reason(job.projectId) !== undefined;
      return (
        job.target?.kind === 'dedicated' &&
        job.target.workspace?.kind === 'project' &&
        projects.holdsWorkspace(job.target.workspace.projectSlug)
      );
    };
  }

  /** Why a job starts no run now, whoever asks; one reading per claim. */
  private jobRefusal():
    | ((job: StoredSchedulerJob) => string | undefined)
    | undefined {
    const { jobRefusal, jobOwnership } = this.options;
    if (!jobOwnership) return jobRefusal && ((job) => jobRefusal(job));
    const wontRun = jobOwnerHolds(jobOwnership);
    return (job) => {
      const why = wontRun(job);
      return why ? JOB_WONT_RUN_REASON[why] : jobRefusal?.(job);
    };
  }

  /**
   * While the owner is alone here, a job nobody is recorded for is theirs, and
   * so is one from a phone Station has long forgotten. It is recorded so, and
   * then stays theirs when somebody else joins: otherwise it would stop running
   * that day.
   */
  private adoptOwnersJobs(): void {
    const ownership = this.options.jobOwnership;
    if (!ownership) return;
    try {
      const adopted = this.ledger.adoptJobs(
        ownership.owner,
        becomesOwners(ownership),
        Date.now(),
      );
      if (adopted > 0)
        this.options.logger?.info('Recorded the owner on older jobs', {
          count: adopted,
        });
    } catch (error) {
      // The ledger reports itself on its next read; the jobs still run.
      this.options.logger?.warn('Could not record owners of jobs', { error });
    }
  }

  /** The adapter a Project job's run invokes in place of a bare turn. */
  private projectTurnAdapter(
    projectId: string,
    jobName: string,
  ): ScheduledTurnAdapter {
    const runner = this.options.projectRuns;
    return {
      invoke: (input) =>
        runner
          ? runner.invoke({
              ...input,
              projectId,
              jobName,
              // The claimed receipt's job, so the Task title a run creates
              // stays the one it was claimed under.
              jobLabel: input.receipt.job.displayName ?? jobName,
              // The claimed receipt's own job, so an edit between claim and
              // run never changes who this run acts as.
              createdBy: input.receipt.job.createdBy,
              onConversation: (conversationId) =>
                this.ledger.recordRunConversation(
                  input.receipt.id,
                  conversationId,
                ),
            })
          : Promise.resolve({
              kind: 'definitely-not-invoked',
              error: 'Project schedules are unavailable on this Station',
            }),
    };
  }

  private async executeJob(initialReceipt: SchedulerDispatchReceipt) {
    const result = await this.executeJobLifecycle(initialReceipt);
    if (!result.success && result.outcome !== 'deferred')
      await this.reconcileFatigue();
    return result;
  }

  /**
   * Fatigue: an automation whose last `fatigueFailureThreshold` occurrences
   * failed is disabled, and the person is told once. The ledger makes the
   * disable and the owed notification one transaction (`applyFatigue`),
   * conditional on the job still being enabled, so a crash after the fifth
   * failure is caught by the next reconcile (startup, each tick, each failed
   * run), and a crash before the bell leaves it owed for the sweep below.
   * The count is derived from the run log, so a success resets it, and so
   * does a person turning the job back on (`failureCountResetAt`).
   */
  private async reconcileFatigue(): Promise<void> {
    if (this.closed) return;
    const applied = this.ledger.applyFatigue(
      AUTOMATION_RUN_POLICY.fatigueFailureThreshold,
    );
    if (applied.kind === 'available')
      for (const announcement of applied.value)
        this.observe(() => {
          const logs = this.ledger.logs(announcement.jobName, 50);
          const target =
            logs.kind === 'available'
              ? logs.value.at(-1)?.runTarget
              : undefined;
          this.options.logger?.warn(
            'Automation disabled after repeated failures',
            {
              jobId: announcement.jobId,
              runId: announcement.id,
              targetKind:
                target === null ? 'untargeted' : (target?.kind ?? 'unknown'),
              errorClass: 'SchedulerFatigue',
            },
          );
        });
    await this.sweepOwedFatigueAnnouncements();
  }

  /**
   * What people call each job, by slug, read now. A notification about a
   * job says the name the person reads; a job without one, or a read that
   * fails, leaves the slug.
   */
  private jobLabels(): Map<string, string> {
    const jobs = this.ledger.list();
    return new Map(
      jobs.kind === 'available'
        ? jobs.value.flatMap((job) =>
            job.displayName ? [[job.name, job.displayName] as const] : [],
          )
        : [],
    );
  }

  private async sweepOwedFatigueAnnouncements(): Promise<void> {
    if (this.stopping || this.closed) return;
    const owed = this.ledger.owedFatigueAnnouncements();
    if (owed.kind !== 'available') return;
    const labels = owed.value.length > 0 ? this.jobLabels() : new Map();
    const delivered = owed.value.map((announcement) =>
      this.announceOwedNotification({
        id: announcement.id,
        jobName: announcement.jobName,
        // The announcement's id is the job's and that occurrence's.
        occurrenceId: announcement.id.slice(announcement.jobId.length + 1),
        category: 'job-failure',
        title: labels.get(announcement.jobName) ?? announcement.jobName,
        failureCode: announcement.reasonCode,
        // The count includes runs whose outcome is unknown, so it says what
        // is true of every counted run: none of them worked.
        body: `Paused itself: its last ${announcement.failures} runs didn't work. Fix it, then resume it.`,
        dedupeTag: fatigueDedupeTag(announcement.id),
        outbox: this.fatigueOutbox,
      }),
    );
    await Promise.all(delivered);
  }

  private async executeJobLifecycle(initialReceipt: SchedulerDispatchReceipt) {
    const { job } = initialReceipt;
    const done = this.trackJob(initialReceipt.id);
    let receipt = initialReceipt;
    let releaseInvocation: (() => void) | undefined;
    // archive#1897 logging slice 3: bound ONCE per execution attempt, so
    // this run's own start/success/failure log lines all carry the SAME
    // `jobName`/`jobRunId` a `read_logs?q=<id>` query can key off — there
    // was no Logger-seam logging anywhere on this path before (only the
    // `broadcast()` SSE events below, which this does not replace).
    try {
      for (;;) {
        if (this.stopping) {
          return {
            logId: `${receipt.id}-${receipt.attempt}`,
            outcome: 'indeterminate' as const,
            success: false,
            error: 'Scheduler stopped before the next retry invocation',
            durationSecs: 0,
          };
        }
        const attempt = receipt.attempt;
        const maxAttempts = receipt.maxAttempts;
        const id = `${receipt.id}-${attempt}`;
        // A targeted run's own work is one hand-off to a conversation; it
        // draws on its own pool and never on the invocation permits. It has
        // no retries, so the waiting-retry branch below is never its path.
        const targeted = job.target !== undefined;
        if (
          !receipt.manual &&
          (targeted
            ? this.activeConversationHandoffs.size >=
              SCHEDULER_EXECUTION_LIMITS.maxConcurrentConversationHandoffs
            : this.activeInvocations.size >=
              SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs)
        ) {
          if (attempt > 1) {
            const reason = SCHEDULER_EXECUTION_LIMITS.concurrencyDeferralReason;
            this.observe(() =>
              this.options.logger?.warn(
                'Scheduler retry waiting for invocation capacity',
                {
                  jobId: receipt.jobId,
                  runId: id,
                  targetKind: job.target?.kind ?? 'untargeted',
                },
              ),
            );
            this.recordConcurrencyDeferral('waiting');
            this.observe(() =>
              this.broadcast({
                event: 'job.deferred',
                job: job.name,
                provider: this.id,
                id,
                reason,
                disposition: 'waiting',
              }),
            );
            releaseInvocation = await this.waitForInvocationCapacity(id);
            const admitted = Boolean(releaseInvocation) && !this.stopping;
            this.recordConcurrencyDeferral(admitted ? 'admitted' : 'stopped');
            this.observe(() =>
              this.options.logger?.info(
                'Scheduler retry invocation capacity wait ended',
                {
                  jobId: receipt.jobId,
                  runId: id,
                  targetKind: job.target?.kind ?? 'untargeted',
                },
              ),
            );
            if (!admitted) {
              releaseInvocation?.();
              releaseInvocation = undefined;
              return {
                logId: id,
                outcome: 'indeterminate' as const,
                success: false,
                error: 'Scheduler stopped before the next retry invocation',
                durationSecs: 0,
              };
            }
          } else {
            const released = receipt.releaseDeferred();
            const reason = SCHEDULER_EXECUTION_LIMITS.concurrencyDeferralReason;
            if (released.kind === 'applied') {
              this.observe(() =>
                this.options.logger?.warn(
                  'Scheduler occurrence deferred by concurrency limit',
                  {
                    jobId: receipt.jobId,
                    runId: id,
                    targetKind: job.target?.kind ?? 'untargeted',
                    errorClass: 'SchedulerCapacityDeferred',
                  },
                ),
              );
              this.recordConcurrencyDeferral('released');
              this.observe(() =>
                this.broadcast({
                  event: 'job.deferred',
                  job: job.name,
                  provider: this.id,
                  id,
                  reason,
                  disposition: 'released',
                }),
              );
              return {
                logId: `${receipt.id}-${receipt.attempt}`,
                outcome: 'deferred' as const,
                success: false,
                error: `Scheduler job deferred: ${reason} (${SCHEDULER_EXECUTION_LIMITS.maxConcurrentJobs} concurrent jobs)`,
                durationSecs: 0,
              };
            }
            this.observe(() =>
              this.options.logger?.warn(
                'Scheduler concurrency deferral receipt was indeterminate',
                {
                  jobId: receipt.jobId,
                  runId: id,
                  targetKind: job.target?.kind ?? 'untargeted',
                  errorClass: 'SchedulerDeferralIndeterminate',
                },
              ),
            );
            this.recordConcurrencyDeferral('indeterminate');
            return {
              logId: id,
              outcome: 'indeterminate' as const,
              success: false,
              error: `Scheduler concurrency deferral receipt is ${released.kind}`,
              durationSecs: 0,
            };
          }
        }
        releaseInvocation ??= targeted
          ? this.trackConversationHandoff(id)
          : this.trackInvocation(id);
        // Read at call time: the permit this attempt holds, released once.
        const releaseHeld = () => releaseInvocation?.();
        let jobLogger: Logger | undefined;
        try {
          jobLogger = this.options.logger?.child(
            schedulerJobCorrelationBindings({
              jobId: receipt.jobId,
              jobRunId: id,
              targetKind: job.target?.kind ?? 'untargeted',
            }),
          );
        } catch {
          // Logging is observer-only and cannot prevent durable invocation.
        }
        this.observe(() => jobLogger?.info('Scheduler job started', {}));
        this.observe(() =>
          this.broadcast({
            event: 'job.started',
            job: job.name,
            provider: this.id,
            id,
          }),
        );
        const refusal = this.jobRefusal()?.(job);
        const monitorResult = refusal
          ? undefined
          : await this.executeExternalMonitor(receipt);
        const result =
          monitorResult ??
          (await executeSchedulerJobAttempt({
            job,
            id,
            manual: receipt.manual,
            attempt,
            maxAttempts,
            startedAt: receipt.startedAt,
            receipt,
            refusal,
            turnAdapter: job.projectId
              ? this.projectTurnAdapter(job.projectId, job.name)
              : this.options.turnAdapter,
            // A Project run waits for its Task's turn, like a targeted run.
            ...(job.projectId ? { timeoutMs: TARGETED_JOB_TIMEOUT } : {}),
            ...(job.target
              ? {
                  conversationRuns: this.options.conversationRuns,
                  lastSuccessAt: this.lastSuccessAt(receipt.jobId),
                  // The turn is queued (or the dedicated chat started): the
                  // rest is waiting on the conversation, not scheduler work.
                  onHandedOff: releaseHeld,
                  onConversationStarted: (conversationId: string) => {
                    const bound = this.ledger.bindDedicatedConversation(
                      receipt.jobId,
                      conversationId,
                      job.target!,
                      receipt.id,
                    );
                    if (bound.kind === 'unavailable')
                      this.options.logger?.warn(
                        'Automation conversation could not be recorded',
                        {
                          jobId: receipt.jobId,
                          runId: id,
                          targetKind: job.target!.kind,
                        },
                      );
                  },
                }
              : {}),
            notificationService: this.notificationService,
            broadcast: (event) => this.broadcast(event),
            announcementOutbox: this.announcementOutbox,
            announcedRunIds: this.announcedRunIds,
            logger: jobLogger,
            signal: this.stopController.signal,
          }));
        // The provider/monitor attempt has settled. Durable retry handling,
        // notifications, and configured backoff remain part of this job
        // lifecycle, but none is an active invocation and none holds a slot.
        releaseInvocation();
        releaseInvocation = undefined;
        if (result.pendingNotInvoked) {
          const pending = result.pendingNotInvoked;
          const recovered = await this.retryNotInvokedTransition(pending);
          if (!recovered) return result;
          // `stale` is the one recovery that wrote nothing: no failed row
          // exists for this attempt, so there is nothing to announce.
          if (recovered.kind === 'stale') return result;
          // `terminal` and `claimed` both mean the retained transition landed
          // and THIS attempt is now a durable failed run. The execution path
          // could not announce it — its own transition came back unavailable,
          // which is why the capability was retained — so this is the only
          // place that can. The reason announced is the one the ledger stored
          // (`pending.input.error`), not `result.error`, which carries a
          // storage-unavailable parenthetical the run row never shows.
          await this.trackAnnouncement(
            announceSchedulerJobFailure({
              job: job.name,
              id: result.logId,
              error: pending.input.error,
              broadcast: (event) => this.broadcast(event),
              notificationService: this.notificationService,
              outbox: this.announcementOutbox,
              announcedRunIds: this.announcedRunIds,
            }),
          );
          if (recovered.kind === 'terminal') {
            return {
              ...result,
              outcome: 'not-invoked',
              pendingNotInvoked: undefined,
            };
          }
          // `recordNotInvoked` has now durably advanced the exact receipt to
          // its next pre-invocation attempt.  It is just as retryable as the
          // ordinary `retryReceipt` path below, so do not let a transient
          // storage ambiguity bypass the job's configured backoff.
          if (!(await this.waitForConfiguredRetry(job))) {
            return this.stoppedRetryResult(result, recovered.receipt);
          }
          receipt = recovered.receipt;
          continue;
        }
        if (!result.retryReceipt) return result;
        if (!(await this.waitForConfiguredRetry(job))) {
          return this.stoppedRetryResult(result, result.retryReceipt);
        }
        receipt = result.retryReceipt;
      }
    } finally {
      releaseInvocation?.();
      done();
    }
  }

  /**
   * A monitor consumes the scheduler's already-atomic occurrence claim, then
   * settles a zero-turn outcome before an adapter can run. The same claim is
   * therefore the concurrency/restart fence for baseline and unchanged
   * observations as well as ordinary scheduled work.
   */
  private async executeExternalMonitor(
    receipt: SchedulerDispatchReceipt,
  ): Promise<SchedulerExecutionResult | undefined> {
    const config = receipt.job.monitor;
    if (!config) return undefined;
    const started = Date.now();
    const probed = await probeGitHubPullRequest(
      config,
      fetch,
      this.options.integrationSecretResolver,
    );
    let decision = decideExternalMonitor({
      state: receipt.job.monitorState,
      observation: probed.observation,
      actionable: probed.actionable,
      budget: config.budget,
    });
    this.broadcast({
      event: 'monitor.observed',
      job: receipt.job.name,
      provider: this.id,
      id: receipt.id,
      monitorOutcome: decision.outcome,
    });
    const prior = receipt.job.monitorState ?? {};
    let triggeredTaskId: string | undefined;
    let taskStartedOrAdopted = false;
    // A legacy/malformed monitor must not fall through to the generic model
    // adapter. Monitor dispatch is Task-only and has no trust/retry fallback.
    if (
      decision.shouldDispatch &&
      (!config.projectId ||
        !config.agentId ||
        !this.options.onActionableMonitor)
    ) {
      decision = {
        outcome: 'unavailable',
        fingerprint: decision.fingerprint,
        shouldDispatch: false,
        nextAction:
          'Monitor authority is incomplete; configure a project and Agent.',
      };
    }
    if (
      decision.shouldDispatch &&
      config.projectId &&
      decision.fingerprint &&
      this.options.onActionableMonitor
    ) {
      const reservation = this.ledger.reserveMonitorTrigger({
        monitorId: receipt.jobId,
        ownerId: 'personal',
        fingerprint: decision.fingerprint,
        budget: config.budget,
      });
      if (reservation.kind === 'blocked') {
        decision = {
          outcome: 'budget-exhausted',
          fingerprint: decision.fingerprint,
          shouldDispatch: false,
          nextAction:
            reservation.reason === 'unknown-usage'
              ? 'Completed-turn usage is unknown; resolve the prior task before restarting.'
              : 'Monitor budget is exhausted.',
        };
      } else if (reservation.kind === 'unavailable') {
        decision = {
          outcome: 'unavailable',
          shouldDispatch: false,
          nextAction: 'Monitor accounting storage is unavailable.',
        };
      } else if (reservation.kind === 'terminal') {
        decision = {
          outcome: 'terminal',
          fingerprint: decision.fingerprint,
          shouldDispatch: false,
          nextAction:
            'This revision already reached a terminal monitor outcome.',
        };
      } else if (reservation.kind === 'adopt' && reservation.task) {
        // Crash after attaching the Task but before projecting monitorState:
        // retain the exact Task/session receipt and never dispatch again.
        triggeredTaskId = reservation.task.taskId;
        taskStartedOrAdopted = true;
      } else if (reservation.kind === 'adopt') {
        // A crashed process has an admitted revision but no durable Task
        // receipt. Starting another Task would be an unauthorized duplicate.
        this.ledger.settleMonitorTrigger({
          triggerId: reservation.triggerId,
          terminal: 'indeterminate',
        });
        return {
          logId: `${receipt.id}-${receipt.attempt}`,
          outcome: 'indeterminate',
          success: false,
          error: 'Monitor dispatch was adopted without a Task receipt.',
          durationSecs: (Date.now() - started) / 1000,
        };
      } else {
        const controller = new AbortController();
        const deadlineAt = Date.parse(reservation.deadlineAt);
        const timer = Number.isFinite(deadlineAt)
          ? setTimeout(
              () => {
                this.monitorDeadlineTimers.delete(reservation.triggerId);
                controller.abort(new Error('monitor runtime budget exceeded'));
              },
              Math.max(0, deadlineAt - Date.now()),
            )
          : undefined;
        if (timer) this.monitorDeadlineTimers.set(reservation.triggerId, timer);
        const signal = AbortSignal.any([
          this.stopController.signal,
          controller.signal,
        ]);
        let dispatched: Awaited<
          ReturnType<NonNullable<typeof this.options.onActionableMonitor>>
        >;
        try {
          dispatched = await this.options.onActionableMonitor({
            jobName: receipt.job.name,
            jobLabel: receipt.job.displayName ?? receipt.job.name,
            jobId: receipt.jobId,
            fingerprint: decision.fingerprint,
            triggerId: reservation.triggerId,
            projectId: config.projectId!,
            agentId: config.agentId,
            prompt: receipt.job.prompt,
            createdBy: receipt.job.createdBy,
            principal: {
              kind: 'scheduled-job',
              jobId: receipt.jobId,
              runId: receipt.id,
            },
            monitor: {
              signal,
              deadlineAt,
              maxCompletedTurns: reservation.limits.maxTurns,
              maxTokens: reservation.limits.maxTokens,
              onInitialTurnStarted: (task) => {
                const attached = this.ledger.attachMonitorTask({
                  triggerId: reservation.triggerId,
                  task,
                });
                if (attached.kind !== 'applied') {
                  // The provider has started a real Task turn but the exact
                  // durable receipt could not be retained. Fence it rather
                  // than allowing a later monitor revision to spend around
                  // an un-attributable turn.
                  this.ledger.settleMonitorTrigger({
                    triggerId: reservation.triggerId,
                    terminal: 'indeterminate',
                  });
                }
              },
            },
          });
        } catch {
          this.clearMonitorDeadline(reservation.triggerId);
          this.ledger.settleMonitorTrigger({
            triggerId: reservation.triggerId,
            terminal: 'indeterminate',
          });
          return {
            logId: `${receipt.id}-${receipt.attempt}`,
            outcome: 'indeterminate',
            success: false,
            error: 'Monitor dispatch exceeded its execution bound.',
            durationSecs: (Date.now() - started) / 1000,
          };
        }
        triggeredTaskId = dispatched.task.taskId;
        if (
          this.ledger.attachMonitorTask({
            triggerId: reservation.triggerId,
            task: dispatched.task,
          }).kind !== 'applied'
        ) {
          this.clearMonitorDeadline(reservation.triggerId);
          return {
            logId: `${receipt.id}-${receipt.attempt}`,
            outcome: 'indeterminate',
            success: false,
            error: 'Monitor task receipt could not be persisted.',
            durationSecs: (Date.now() - started) / 1000,
          };
        }
        taskStartedOrAdopted =
          dispatched.outcome === 'started' || dispatched.outcome === 'adopted';
        if (dispatched.outcome === 'possible-start') {
          // A remote start may exist.  Do not settle, release, or account
          // zero usage: the durable reservation is the capacity fence until
          // exact Task/session reconciliation proves otherwise.
          return {
            logId: `${receipt.id}-${receipt.attempt}`,
            outcome: 'indeterminate',
            success: false,
            error:
              'Monitor task dispatch may have started; awaiting reconciliation.',
            durationSecs: (Date.now() - started) / 1000,
          };
        }
        if (!taskStartedOrAdopted) {
          this.clearMonitorDeadline(reservation.triggerId);
          this.ledger.settleMonitorTrigger({
            triggerId: reservation.triggerId,
            terminal:
              dispatched.outcome === 'definitely-not-started'
                ? 'failed'
                : 'indeterminate',
            ...(dispatched.outcome === 'definitely-not-started'
              ? { usage: { turns: 0, tokens: 0, runtimeMs: 0 } }
              : {}),
          });
          return {
            logId: `${receipt.id}-${receipt.attempt}`,
            outcome:
              dispatched.outcome === 'definitely-not-started'
                ? 'failed'
                : 'indeterminate',
            success: false,
            error: `Monitor task dispatch ${dispatched.outcome}.`,
            durationSecs: (Date.now() - started) / 1000,
          };
        }
      }
    }
    const monitorState = {
      ...prior,
      lastObservedAt: probed.observation.observedAt,
      lastOutcome: decision.outcome,
      nextAction: decision.nextAction,
      ...(decision.outcome === 'baseline' && decision.fingerprint
        ? { lastSuccessfulFingerprint: decision.fingerprint }
        : {}),
      ...(decision.outcome === 'actionable' &&
      decision.fingerprint &&
      taskStartedOrAdopted
        ? { lastTriggeredFingerprint: decision.fingerprint }
        : {}),
      ...(triggeredTaskId ? { triggeredTaskId } : {}),
    };
    if (decision.outcome === 'actionable')
      this.broadcast({
        event: 'monitor.actionable',
        job: receipt.job.name,
        provider: this.id,
        id: receipt.id,
        monitorOutcome: 'actionable',
      });
    if (
      decision.outcome === 'budget-exhausted' ||
      decision.outcome === 'unavailable'
    )
      this.broadcast({
        event: 'monitor.blocked',
        job: receipt.job.name,
        provider: this.id,
        id: receipt.id,
        monitorOutcome: decision.outcome,
        error: decision.nextAction,
      });
    const probeTerminalOutcome =
      decision.outcome === 'terminal' ||
      decision.outcome === 'unauthorized' ||
      decision.outcome === 'budget-exhausted';
    if (probeTerminalOutcome) {
      const recorded = this.ledger.recordMonitorProbeTerminal({
        name: receipt.job.name,
        monitorId: receipt.jobId,
        outcome:
          decision.outcome as MonitorProbeTerminalAnnouncement['outcome'],
        monitorState,
      });
      if (recorded.kind === 'unavailable') {
        return {
          logId: `${receipt.id}-${receipt.attempt}`,
          outcome: 'indeterminate',
          success: false,
          error: 'Monitor terminal outcome could not be persisted.',
          durationSecs: (Date.now() - started) / 1000,
        };
      }
      if (recorded.kind === 'not-found') {
        return {
          logId: `${receipt.id}-${receipt.attempt}`,
          outcome: 'indeterminate',
          success: false,
          error:
            'Monitor changed before its terminal outcome could be recorded.',
          durationSecs: (Date.now() - started) / 1000,
        };
      }
      if (recorded.kind === 'recorded') {
        this.broadcast({
          event: 'monitor.terminal',
          job: receipt.job.name,
          provider: this.id,
          id: recorded.announcement.id,
          monitorOutcome: 'terminal',
        });
        this.announceMonitorProbeTerminal(recorded.announcement);
      }
    } else {
      const stored = this.ledger.update(receipt.job.name, { monitorState });
      if (stored.kind !== 'updated') {
        return {
          logId: `${receipt.id}-${receipt.attempt}`,
          outcome: 'indeterminate',
          success: false,
          error: 'Monitor outcome could not be persisted.',
          durationSecs: (Date.now() - started) / 1000,
        };
      }
    }
    // A newly actionable revision continues through the existing one and only
    // scheduler turn adapter. All other monitor decisions are settled here,
    // so they cannot spend a model turn.
    if (decision.shouldDispatch) {
      if (triggeredTaskId) {
        const invoked = receipt.beginInvocation();
        if (invoked.kind === 'applied')
          receipt.settle({
            success: true,
            state: 'completed',
            completedAt: new Date().toISOString(),
            durationSecs: (Date.now() - started) / 1000,
            output: JSON.stringify({
              monitor: 'actionable',
              taskId: triggeredTaskId,
            }),
          });
        return {
          logId: `${receipt.id}-${receipt.attempt}`,
          outcome: 'completed',
          success: true,
          durationSecs: (Date.now() - started) / 1000,
        };
      }
      return undefined;
    }
    const invoked = receipt.beginInvocation();
    if (invoked.kind !== 'applied') {
      return {
        logId: `${receipt.id}-${receipt.attempt}`,
        outcome: 'indeterminate',
        success: false,
        error: 'Monitor receipt could not be authorized.',
        durationSecs: (Date.now() - started) / 1000,
      };
    }
    const output = JSON.stringify({
      monitor: decision.outcome,
      nextAction: decision.nextAction,
    });
    const settled = receipt.settle({
      success: true,
      state: 'completed',
      completedAt: new Date().toISOString(),
      durationSecs: (Date.now() - started) / 1000,
      output,
    });
    return settled.kind === 'applied'
      ? {
          logId: `${receipt.id}-${receipt.attempt}`,
          outcome: 'completed',
          success: true,
          durationSecs: (Date.now() - started) / 1000,
        }
      : {
          logId: `${receipt.id}-${receipt.attempt}`,
          outcome: 'indeterminate',
          success: false,
          error: 'Monitor outcome could not be settled.',
          durationSecs: (Date.now() - started) / 1000,
        };
  }

  private clearMonitorDeadline(triggerId: string): void {
    const timer = this.monitorDeadlineTimers.get(triggerId);
    if (timer) clearTimeout(timer);
    this.monitorDeadlineTimers.delete(triggerId);
  }

  private async waitForConfiguredRetry(
    job: Readonly<Pick<SchedulerJob, 'retryDelaySecs'>>,
  ): Promise<boolean> {
    const delayMs = Math.max(0, (job.retryDelaySecs ?? 0) * 1000);
    if (
      delayMs > 0 &&
      !(await waitForRetry(delayMs, this.stopController.signal))
    ) {
      return false;
    }
    return !this.stopping;
  }

  private stoppedRetryResult(
    result: SchedulerExecutionResult,
    retryReceipt: SchedulerDispatchReceipt,
  ) {
    return {
      logId: `${retryReceipt.id}-${retryReceipt.attempt}`,
      outcome: 'indeterminate' as const,
      success: false,
      error: 'Scheduler stopped before the next retry invocation',
      durationSecs: result.durationSecs,
    };
  }

  /**
   * A definitely-not-invoked adapter result is safe to retry only after its
   * exact durable transition advances the same receipt. Retain that closure
   * across transient SQLite ambiguity; do not claim a new run or invoke the
   * adapter until `recordNotInvoked` returns the advanced capability.
   */
  private async retryNotInvokedTransition(
    pending: NonNullable<SchedulerExecutionResult['pendingNotInvoked']>,
  ) {
    let delayMs = 25;
    while (!this.stopping) {
      if (!(await waitForRetry(delayMs, this.stopController.signal))) {
        return undefined;
      }
      const outcome = pending.receipt.recordNotInvoked(pending.input);
      if (outcome.kind !== 'unavailable') return outcome;
      // A damaged store will not become readable by asking again, and this
      // loop would otherwise hammer it every 250ms until `stop()`. Give up
      // the same way the stopping path does (archive#3220).
      //
      // The cost, stated plainly: this run's provenance DEGRADES. It was
      // proved-not-invoked — an exact fact the adapter reported — and giving
      // up abandons the one capability that could record it. The claim stays
      // durable with `invocation_started = 1`, so `reconcileDeadClaims` will
      // later write it as `indeterminate` ("may already have happened"),
      // which is weaker but not false. Spinning on SQLITE_CORRUPT to preserve
      // the stronger word is the worse trade.
      //
      // Only the corrupt case is bounded here. The transient loop is still
      // unbounded-until-stop by design: contention does resolve, and the
      // capability is worth retaining across it. That asymmetry is
      // deliberate, not an oversight.
      if (outcome.reason === 'corrupt') return undefined;
      // Bound each wait while retaining the one exact capability. `stop()`
      // aborts this wait, so there is no detached retry timer after close.
      delayMs = Math.min(delayMs * 2, 250);
    }
    return undefined;
  }

  private recordConcurrencyDeferral(
    disposition: SchedulerConcurrencyDisposition,
  ): void {
    this.observe(() =>
      schedulerConcurrencyDeferrals.add(1, {
        reason: SCHEDULER_EXECUTION_LIMITS.concurrencyDeferralReason,
        disposition,
      }),
    );
  }

  private broadcast(event: SchedulerEvent) {
    this.sse.broadcast({ ...event });
  }

  private checkHealth() {
    if (!this.lastTickAt) return;
    const age = Date.now() - this.lastTickAt;
    if (age > HEALTH_WINDOW_MS) {
      this.standsStill = true;
      this.notificationService?.dispatch('scheduler-health', () =>
        this.notificationService!.schedule('scheduler', {
          category: 'scheduler-unhealthy',
          title: "Automations aren't running",
          // No body: the bell row already says how long ago this was raised, and
          // a second "N min ago" under it only repeats that age.
          priority: 'high',
          dedupeTag: 'scheduler:heartbeat-stale',
          actions: [{ id: 'view-scheduler', label: 'Open Automations' }],
          metadata: {
            lastTickAt: new Date(this.lastTickAt).toISOString(),
            link: '/automations',
          },
        }),
      );
    }
  }

  /**
   * When it last ran, while it does not run and an automation waits for it.
   * Answers without the storage too, which may be what keeps it from running.
   */
  standsStillSince(): string | undefined {
    if (!this.standsStill) return undefined;
    const jobs = this.ledger.list();
    if (jobs.kind === 'available' && !jobs.value.some(({ enabled }) => enabled))
      return undefined;
    return new Date(this.lastTickAt).toISOString();
  }

  // ── ISchedulerProvider ──

  readProposalReceipt(proposalId: string, personId: string, key: string) {
    return this.requireRead(
      this.ledger.readProposalReceipt(proposalId, personId, key),
    );
  }

  async listJobs(): Promise<SchedulerJob[]> {
    const hold = this.options.projectHold;
    let projectHolds: ReturnType<typeof projectScheduleHolds> | undefined;
    const wontRunFor = jobOwnerHolds(this.options.jobOwnership);
    return this.requireRead(this.ledger.listViews()).map((view) => {
      const wontRun = wontRunFor(view);
      // It waits for the owner to take it over, once, with the other held ones.
      // That it failed before is no second thing to do about it.
      const {
        consecutiveFailures: _failures,
        pausedItself: _paused,
        ...waiting
      } = view;
      const job = wontRun ? { ...waiting, wontRun, nextRun: undefined } : view;
      if (job.projectId && hold) {
        projectHolds ??= projectScheduleHolds(hold);
        const projectHold = projectHolds.reason(job.projectId);
        if (projectHold) return { ...job, projectHold, nextRun: undefined };
      }
      if (!job.monitor || !job.unattendedPrincipal) return job;
      const accounting = this.ledger.readMonitorAccounting({
        monitorId: job.unattendedPrincipal.jobId,
        ownerId: 'personal',
      });
      if (accounting.kind !== 'available') return job;
      return {
        ...job,
        monitorState: {
          ...job.monitorState,
          ...(accounting.value.fingerprint
            ? { lastTriggeredFingerprint: accounting.value.fingerprint }
            : {}),
          ...(accounting.value.task?.taskId
            ? { triggeredTaskId: accounting.value.task.taskId }
            : {}),
          ...(accounting.value.triggerId
            ? { triggerId: accounting.value.triggerId }
            : {}),
          completedTurns: accounting.value.completedTurns,
          consumedTokens: accounting.value.consumedTokens,
          consumedRuntimeMs: accounting.value.consumedRuntimeMs,
          usageKnown: accounting.value.usageKnown,
          needsResolution: accounting.value.needsResolution || undefined,
        },
      };
    });
  }

  async addJob(opts: AddJobOpts): Promise<string> {
    return this.storeNewJob(opts).output;
  }

  /**
   * `addJob`, also answering the slug the job was stored under. `replayed` is
   * set when the request key had already created a job, which is answered
   * as it was and never stored again.
   */
  async createJob(
    opts: AddJobOpts,
    approval?: SchedulerProposalCreate,
  ): Promise<{
    readonly output: string;
    readonly name: string;
    readonly jobId?: string;
    readonly replayed?: true;
  }> {
    return this.storeNewJob(opts, approval);
  }

  /**
   * Validates and stores a new job synchronously, so `addJob` settles in the
   * same turn it always has. No production caller depends on that; the
   * scheduler's retry-capacity test does, because it starts each run right
   * after `addJob` and expects the earlier runs to still be invoking.
   */
  private storeNewJob(
    opts: AddJobOpts,
    approval?: SchedulerProposalCreate,
  ): {
    readonly output: string;
    readonly name: string;
    readonly jobId?: string;
    readonly replayed?: true;
  } {
    // Whatever stores a job, not only the route: none is made that won't run.
    const ownership = this.options.jobOwnership;
    if (
      ownership &&
      !(opts.createdBy && ownership.isOwner(opts.createdBy.userId))
    )
      throw new SchedulerJobNotOwnersError();
    const displayName = opts.displayName?.trim() || undefined;
    if (!opts.name?.trim() && !displayName)
      throw new Error('Job name is required');
    if (!opts.prompt?.trim()) throw new Error('Job prompt is required');
    if (opts.cron !== undefined && opts.schedule !== undefined) {
      throw new Error('Use either cron or schedule, not both');
    }
    if (
      opts.eventTrigger !== undefined &&
      (opts.eventTrigger.kind !== 'inbound-webhook' ||
        !isInboundWebhookTokenId(opts.eventTrigger.tokenId) ||
        opts.cron !== undefined ||
        opts.schedule !== undefined ||
        opts.target?.kind !== 'conversation')
    )
      throw new Error('An event trigger requires a conversation and no timer');
    if (opts.monitor) {
      // Validate at the durable configuration boundary, not after a timer
      // wakes. This also keeps the fixed-host/SSRF policy out of UI-only code.
      parseGitHubPullRequestTarget(opts.monitor.target);
      assertMonitorAuthority(opts);
    }
    const target = acceptedTarget(opts.target);
    assertTargetAuthority({ ...opts, target });
    const projectId = this.acceptedProjectId(opts, target);
    const schedule = opts.schedule as Schedule | undefined;
    if (schedule !== undefined) {
      const err = validateSchedule(schedule);
      if (err !== null) throw new Error(`Invalid schedule: ${err}`);
    }
    const createdAt = new Date().toISOString();
    const stored = (name: string): StoredSchedulerJob => ({
      name,
      ...(displayName ? { displayName } : {}),
      cron: opts.cron,
      schedule,
      ...(opts.eventTrigger ? { eventTrigger: opts.eventTrigger } : {}),
      prompt: opts.prompt,
      // A monitor has exactly one Task-Agent authority: monitor.agentId.
      // Never persist a second scheduler-level agent that could diverge.
      agent: opts.monitor ? undefined : opts.agent,
      retryCount: opts.retryCount,
      retryDelaySecs: opts.retryDelaySecs,
      ...(target ? { target } : {}),
      // #2377 slice D: every job records who its runs act as.
      ...(opts.createdBy ? { createdBy: opts.createdBy } : {}),
      ...(projectId ? { projectId } : {}),
      monitor: opts.monitor
        ? {
            ...opts.monitor,
            budget: normalizeMonitorBudget(opts.monitor.budget),
          }
        : undefined,
      enabled: opts.enabled !== false,
      createdAt,
    });
    // An explicit slug is the caller's identity: a taken one is refused. A
    // create that names only a display name gets the first unused slug it
    // suggests, decided here, where every job is visible, and bounded.
    const candidates = opts.name?.trim()
      ? [opts.name]
      : schedulerJobSlugCandidates(displayName!);
    // A key is bound to the creator and to what was asked, so it replays only
    // the same request from the same person.
    const fingerprintFields = {
      name: opts.name?.trim() || undefined,
      displayName,
      cron: opts.cron,
      schedule,
      eventTrigger: opts.eventTrigger,
      prompt: opts.prompt,
      agent: opts.agent,
      retryCount: opts.retryCount ?? 0,
      retryDelaySecs: opts.retryDelaySecs ?? 0,
      target,
      projectId,
      monitor: opts.monitor
        ? {
            ...opts.monitor,
            budget: normalizeMonitorBudget(opts.monitor.budget),
          }
        : undefined,
      trustAllTools: opts.trustAllTools === true,
    };
    if (approval && opts.createdBy?.userId !== approval.personId)
      throw new SchedulerRequestKeyReusedError();
    const key = approval?.key ?? opts.requestKey;
    const request =
      typeof key === 'string' && key
        ? {
            key,
            scope: opts.createdBy?.userId ?? '',
            fingerprint: createRequestFingerprint({
              ...fingerprintFields,
              enabled: opts.enabled !== false,
              ...(approval
                ? { action: 'approve-proposal', proposalId: approval.id }
                : {}),
            }),
            ...(approval
              ? {
                  proposal: {
                    id: approval.id,
                    replayOnly: approval.replayOnly,
                  },
                }
              : opts.enabled === false
                ? {}
                : {
                    compatibleFingerprints: [
                      createRequestFingerprint(fingerprintFields),
                      ...[false, true].map((notifyStart) =>
                        createRequestFingerprint({
                          ...fingerprintFields,
                          notifyStart,
                        }),
                      ),
                    ],
                    allowLegacyFingerprint: true,
                  }),
          }
        : undefined;
    for (const name of candidates) {
      const result = this.ledger.create(stored(name), request);
      if (result.kind === 'unavailable') throw storageError(result);
      if (result.kind === 'key-reused')
        throw new SchedulerRequestKeyReusedError();
      if (result.kind === 'replayed')
        return {
          output: `Job '${result.name}' created`,
          name: result.name,
          ...(approval ? { jobId: result.jobId } : {}),
          replayed: true,
        };
      if (result.kind !== 'exists') {
        if (schedule?.kind === 'at' && opts.enabled !== false)
          this.scheduleWake(schedule.timeMs);
        return {
          output: `Job '${name}' created`,
          name,
          ...(approval ? { jobId: result.jobId } : {}),
        };
      }
    }
    throw opts.name?.trim()
      ? new SchedulerJobConflictError(opts.name)
      : new SchedulerJobConflictError(
          candidates[0]!,
          `Too many automations already have names like '${displayName}'. Choose a different name.`,
        );
  }

  async editJob(
    target: string,
    opts: Record<string, unknown>,
    expectedJobId?: string,
  ): Promise<string> {
    const normalized: Record<string, unknown> =
      typeof opts.cron === 'string'
        ? {
            ...opts,
            schedule: { kind: 'cron' as const, expr: opts.cron },
          }
        : { ...opts };
    // A rename never touches `name`: the ledger skips it. `null` removes the
    // display name, and an undefined key is not stored.
    if (normalized.displayName === null) normalized.displayName = undefined;
    const schedule = normalized.schedule as Schedule | undefined;
    if (schedule !== undefined) {
      const error = validateSchedule(schedule);
      if (error !== null) throw new Error(`Invalid schedule: ${error}`);
    }
    this.assertEditKeepsTargetAuthority(target, normalized);
    this.assertEditKeepsProject(target, normalized);
    let durableUpdate = normalized;
    if (normalized.monitor && typeof normalized.monitor === 'object') {
      // Monitor authority has no top-level Agent. Strip compatibility input
      // before either a reset transaction or an ordinary budget-only save.
      durableUpdate = { ...normalized };
      delete durableUpdate.agent;
      parseGitHubPullRequestTarget(
        (normalized.monitor as { target: string }).target,
      );
      const existing = this.ledger.list();
      if (existing.kind === 'unavailable') throw storageError(existing);
      const job = existing.value.find((candidate) => candidate.name === target);
      if (!job) throw new SchedulerJobNotFoundError(target);
      assertMonitorAuthority({
        ...job,
        ...normalized,
        monitor: normalized.monitor as AddJobOpts['monitor'],
      });
      // Ignore a stale generic scheduler-agent field. Monitor ownership is
      // exclusively `monitor.agentId`; a second field cannot reset it.
      const identityChanged =
        monitorIdentity(job.monitor) !== monitorIdentity(normalized.monitor);
      if (identityChanged) {
        const view = this.requireRead(this.ledger.listViews()).find(
          (candidate) => candidate.name === target,
        );
        if (!view?.unattendedPrincipal)
          throw new Error(`Job '${target}' is unavailable for monitor reset`);
        const reset = this.ledger.resetMonitorAndUpdateJob({
          name: target,
          monitorId: expectedJobId ?? view.unattendedPrincipal.jobId,
          ownerId: 'personal',
          update: {
            ...durableUpdate,
            monitor: {
              ...(normalized.monitor as NonNullable<AddJobOpts['monitor']>),
              budget: normalizeMonitorBudget(
                (normalized.monitor as NonNullable<AddJobOpts['monitor']>)
                  .budget,
              ),
            },
            monitorState: {},
          },
        });
        if (reset.kind === 'unavailable') throw storageError(reset);
        if (reset.kind === 'not-found')
          throw new SchedulerJobNotFoundError(target);
        if (reset.kind === 'busy') throw new Error(monitorBusyMessage(target));
        return `Job '${target}' updated`;
      }
    }
    // A legacy client can still send `agent` while editing a monitor. It is
    // irrelevant authority and must neither change nor reset the monitor.
    if (
      normalized.monitor === undefined &&
      Object.hasOwn(normalized, 'agent')
    ) {
      const existing = this.ledger.list();
      if (existing.kind === 'unavailable') throw storageError(existing);
      const job = existing.value.find((candidate) => candidate.name === target);
      if (!job) throw new SchedulerJobNotFoundError(target);
      if (job.monitor) {
        const view = this.requireRead(this.ledger.listViews()).find(
          (candidate) => candidate.name === target,
        );
        if (
          expectedJobId !== undefined &&
          view?.unattendedPrincipal?.jobId !== expectedJobId
        )
          throw new SchedulerJobNotFoundError(target);
        return `Job '${target}' updated`;
      }
    }
    if (normalized.monitor === null) {
      const existing = this.ledger.list();
      if (existing.kind === 'unavailable') throw storageError(existing);
      const job = existing.value.find((candidate) => candidate.name === target);
      if (!job) throw new SchedulerJobNotFoundError(target);
      if (job.monitor) {
        const view = this.requireRead(this.ledger.listViews()).find(
          (candidate) => candidate.name === target,
        );
        if (!view?.unattendedPrincipal)
          throw new Error(`Job '${target}' is unavailable for monitor removal`);
        const cleared = {
          ...normalized,
          monitor: undefined,
          monitorState: undefined,
        };
        const reset = this.ledger.resetMonitorAndUpdateJob({
          name: target,
          monitorId: expectedJobId ?? view.unattendedPrincipal.jobId,
          ownerId: 'personal',
          update: cleared,
        });
        if (reset.kind === 'unavailable') throw storageError(reset);
        if (reset.kind === 'not-found')
          throw new SchedulerJobNotFoundError(target);
        if (reset.kind === 'busy') throw new Error(monitorBusyMessage(target));
        return `Job '${target}' updated`;
      }
      // Explicit removal remains an idempotent update for a job already
      // without a monitor, but do not store JSON null as a phantom config.
      const result = this.ledger.update(
        target,
        { ...normalized, monitor: undefined },
        expectedJobId,
      );
      if (result.kind === 'unavailable') throw storageError(result);
      if (result.kind === 'not-found')
        throw new SchedulerJobNotFoundError(target);
      if (result.kind === 'busy') throw new Error(monitorBusyMessage(target));
      return `Job '${target}' updated`;
    }
    if (
      ['prompt', 'agent', 'target', 'monitor'].some((key) =>
        Object.hasOwn(durableUpdate, key),
      )
    )
      durableUpdate.workChangedAt = new Date().toISOString();
    const result = this.ledger.update(target, durableUpdate, expectedJobId);
    if (result.kind === 'unavailable') throw storageError(result);
    if (result.kind === 'not-found')
      throw new SchedulerJobNotFoundError(target);
    if (result.kind === 'busy') throw new Error(monitorBusyMessage(target));
    if (schedule?.kind === 'at') this.scheduleWake(schedule.timeMs);
    else if (normalized.enabled === true) this.armOneShot(Date.now() - 1);
    return `Job '${target}' updated`;
  }

  /**
   * An edit may add, change or remove a target, or change what a targeted
   * job carries; the result must still satisfy `assertTargetAuthority`. A
   * dedicated target's conversation id stays server-written: an edit that
   * keeps the same dedicated agent and workspace keeps the recorded one.
   *
   * `createdBy` is who every run acts as, so an edit never replaces it: the
   * route's admitted editor becomes the creator only of a job that had none
   * (a legacy job gaining a target). There is no ownership transfer; to act
   * as someone else, that person creates their own automation.
   *
   * Turning a disabled job back on resets its fatigue count: runs that ended
   * before now no longer count toward the threshold.
   */
  private assertEditKeepsTargetAuthority(
    target: string,
    update: Record<string, unknown>,
  ): void {
    const touches = [
      'target',
      'retryCount',
      'monitor',
      'createdBy',
      'enabled',
    ].some((key) => Object.hasOwn(update, key));
    if (!touches) return;
    const existing = this.ledger.list();
    if (existing.kind === 'unavailable') throw storageError(existing);
    const job = existing.value.find((candidate) => candidate.name === target);
    if (!job) throw new Error(`Job '${target}' not found`);
    if (job.createdBy) delete update.createdBy;
    if (update.enabled === true && !job.enabled)
      update.failureCountResetAt = new Date().toISOString();
    if (Object.hasOwn(update, 'target')) {
      const next = update.target as SchedulerAutomationTarget | null;
      if (next === null) {
        update.target = undefined;
      } else {
        const accepted = acceptedTarget(next)!;
        const prior = job.target;
        update.target =
          sameDedicatedScheduleTarget(accepted, prior) && prior?.conversationId
            ? { ...accepted, conversationId: prior.conversationId }
            : accepted;
      }
    }
    assertTargetAuthority({
      monitor: (Object.hasOwn(update, 'monitor')
        ? update.monitor
        : job.monitor) as AddJobOpts['monitor'],
      retryCount: (Object.hasOwn(update, 'retryCount')
        ? update.retryCount
        : job.retryCount) as number | undefined,
      createdBy: (update.createdBy ?? job.createdBy) as AddJobOpts['createdBy'],
      target: (Object.hasOwn(update, 'target') ? update.target : job.target) as
        | SchedulerAutomationTarget
        | undefined,
    });
  }

  /**
   * #5070: a Project job is a Task-starting job in one Project. It names a
   * Project this Station has and carries no target or monitor, which would
   * be a second place for its runs to land.
   */
  private acceptedProjectId(
    opts: Pick<AddJobOpts, 'projectId' | 'monitor'>,
    target: SchedulerAutomationTarget | undefined,
  ): string | undefined {
    if (opts.projectId === undefined) return undefined;
    const projectId =
      typeof opts.projectId === 'string' ? opts.projectId.trim() : '';
    if (!projectId) throw new Error('A Project job needs a Project');
    if (target || opts.monitor) throw new Error(PROJECT_JOB_EXCLUSIVE_MESSAGE);
    if (!this.options.projectRuns || !this.options.projectHold)
      throw new Error('Project schedules are unavailable on this Station');
    if (!this.options.projectHold.projectExists(projectId))
      throw new Error('That Project does not exist on this Station');
    return projectId;
  }

  /** A Project job stays in its Project, and only it may be one. */
  private assertEditKeepsProject(
    target: string,
    update: Record<string, unknown>,
  ): void {
    const touches = ['projectId', 'target', 'monitor'].some(
      (key) => Object.hasOwn(update, key) && update[key] != null,
    );
    if (!touches) return;
    const existing = this.ledger.list();
    if (existing.kind === 'unavailable') throw storageError(existing);
    const job = existing.value.find((candidate) => candidate.name === target);
    if (!job) throw new Error(`Job '${target}' not found`);
    if (
      Object.hasOwn(update, 'projectId') &&
      update.projectId !== job.projectId
    )
      throw new Error(
        'A job belongs to the Project it was created in and cannot move',
      );
    if (job.projectId && (update.target != null || update.monitor != null))
      throw new Error(PROJECT_JOB_EXCLUSIVE_MESSAGE);
  }

  claimedConversationRun(runId: string) {
    const found = this.ledger.claimedConversationRun(runId);
    return found.kind === 'available' ? found.value : undefined;
  }

  /**
   * The owner makes a job that won't run their own. It keeps its schedule,
   * history and whether it is on; its next run is the next one due from now.
   */
  async takeOverJob(
    target: string,
    input: {
      jobId: string;
      owner: SchedulerAutomationCreator;
      /** Where its runs land from now on, when that has to change. */
      runTarget?: SchedulerAutomationTarget;
    },
  ): Promise<void> {
    const job = (await this.listJobs()).find(
      (candidate) =>
        candidate.name === target &&
        candidate.unattendedPrincipal?.jobId === input.jobId,
    );
    if (!job?.wontRun) throw new SchedulerJobNotFoundError(target);
    const result = this.ledger.takeOver({
      name: target,
      jobId: input.jobId,
      from: job.createdBy?.userId,
      owner: input.owner,
      ...(input.runTarget ? { target: input.runTarget } : {}),
      now: Date.now(),
    });
    if (result.kind === 'unavailable') throw storageError(result);
    if (result.kind === 'not-found')
      throw new SchedulerJobNotFoundError(target);
    if (result.kind === 'busy') throw new SchedulerJobRunningError(target);
    this.armOneShot(Date.now() - 1);
  }

  /** #5069: why a manual run of this job is refused now, if it is. */
  private heldRunRefusal(target: string): string | undefined {
    const predicate = this.heldJobPredicate();
    if (!predicate) return undefined;
    const existing = this.ledger.list();
    if (existing.kind === 'unavailable') return undefined;
    const job = existing.value.find((candidate) => candidate.name === target);
    if (!job || !predicate(job)) return undefined;
    const refusal = this.jobRefusal()?.(job);
    if (refusal) return refusal;
    return job.projectId &&
      this.options.projectHold?.projectRunsEnabled?.() === false
      ? `Job '${target}' is a Project schedule. Enable Project schedules in Settings → Advanced → Feature previews to run it.`
      : `Job '${target}' belongs to a paused or archived Project. Resume the Project to run it.`;
  }

  private lastSuccessAt(jobId: string): string | undefined {
    const read = this.ledger.lastSuccessAt(jobId);
    return read.kind === 'available' ? read.value : undefined;
  }

  /** Explicit monitor recovery; generic edit/enable may never revive terminal state. */
  async restartMonitor(
    target: string,
    expectedJobId?: string,
  ): Promise<string> {
    const view = this.requireRead(this.ledger.listViews()).find(
      (candidate) => candidate.name === target,
    );
    if (
      !view ||
      (expectedJobId !== undefined &&
        view.unattendedPrincipal?.jobId !== expectedJobId)
    )
      throw new SchedulerJobNotFoundError(target);
    if (!view.monitor) throw new Error(`Job '${target}' has no monitor`);
    if (!view.unattendedPrincipal)
      throw new Error(`Job '${target}' is unavailable for monitor restart`);
    const updated = this.ledger.resetMonitorAndUpdateJob({
      name: target,
      monitorId: view.unattendedPrincipal.jobId,
      ownerId: 'personal',
      update: { monitorState: {} },
    });
    if (updated.kind === 'unavailable') throw storageError(updated);
    if (updated.kind === 'not-found')
      throw new SchedulerJobNotFoundError(target);
    if (updated.kind === 'busy')
      throw new SchedulerJobConflictError(target, monitorBusyMessage(target));
    this.broadcast({
      event: 'monitor.restarted',
      job: target,
      provider: this.id,
      monitorOutcome: 'pending',
    });
    return `Monitor '${target}' restarted`;
  }

  /**
   * An indeterminate monitor is resolved from the exact Task receipt, never
   * by guessing that its unknown use was zero. This is the explicit escape
   * hatch from an otherwise permanent accounting fence.
   */
  async resolveIndeterminateMonitor(
    target: string,
    input: { triggerId: string; action: 'resolve' },
    expectedJobId?: string,
  ): Promise<string> {
    const view = this.requireRead(this.ledger.listViews()).find(
      (candidate) => candidate.name === target,
    );
    if (
      expectedJobId !== undefined &&
      view?.unattendedPrincipal?.jobId !== expectedJobId
    )
      throw new SchedulerJobNotFoundError(target);
    if (!view?.monitor || !view.unattendedPrincipal)
      throw new Error(`Job '${target}' has no monitor`);
    const trigger = this.requireRead(
      this.ledger.monitorTrigger(input.triggerId),
    );
    if (!trigger || trigger.monitorId !== view.unattendedPrincipal.jobId)
      throw new SchedulerJobNotFoundError(target, 'Monitor trigger not found');
    if (!this.options.readMonitorTerminals)
      throw new Error('Monitor Task evidence is unavailable');
    const terminal = (await this.options.readMonitorTerminals([trigger])).find(
      (candidate) => candidate.triggerId === input.triggerId,
    );
    if (
      !terminal ||
      (terminal.terminal !== 'completed' && terminal.terminal !== 'failed') ||
      !terminal.usage ||
      terminal.usage.turns === undefined ||
      terminal.usage.tokens === undefined ||
      terminal.usage.runtimeMs === undefined
    )
      throw new SchedulerJobConflictError(
        target,
        'Monitor Task has no authoritative terminal usage yet',
      );
    const resolved = this.ledger.resolveIndeterminateMonitor({
      monitorId: view.unattendedPrincipal.jobId,
      ownerId: 'personal',
      triggerId: input.triggerId,
      task: trigger.task,
      terminal: terminal.terminal,
      usage: terminal.usage as {
        turns: number;
        tokens: number;
        runtimeMs: number;
      },
      jobName: target,
      monitorState: {
        ...view.monitorState,
        lastOutcome: 'terminal',
        usageKnown: true,
        nextAction: 'Monitor Task evidence resolved; restart to observe again.',
      },
    });
    if (resolved.kind === 'unavailable') throw storageError(resolved);
    if (resolved.kind !== 'applied')
      throw new SchedulerJobConflictError(
        target,
        'Monitor usage is already settled or does not match its exact Task receipt',
      );
    this.options.onMonitorTerminal?.(input.triggerId);
    this.broadcast({
      event: 'monitor.resolved',
      job: target,
      provider: this.id,
      id: input.triggerId,
      monitorOutcome: 'terminal',
    });
    return `Monitor '${target}' resolved from Task evidence`;
  }

  async removeJob(target: string, expectedJobId?: string): Promise<void> {
    const result = this.ledger.remove(target, expectedJobId);
    if (result.kind === 'unavailable') throw storageError(result);
    if (result.kind === 'not-found')
      throw new SchedulerJobNotFoundError(target);
    if (result.kind === 'busy') throw new Error(monitorBusyMessage(target));
  }

  /** Jobs of this Project that were removed and still have a history. */
  removedJobs(projectId: string): string[] {
    return this.ledger.removedJobs(projectId);
  }

  /** `false` while a run of a removed job is going: try again later. */
  forgetJob(jobId: string): boolean {
    return this.ledger.forget(jobId);
  }

  async runJob(
    target: string,
    expectedJobId?: string,
    requestKey?: string,
  ): Promise<SchedulerManualRunReceipt> {
    const held = this.heldRunRefusal(target);
    if (held) throw new SchedulerJobConflictError(target, held);
    const claimed = this.ledger.claimManual(
      target,
      Date.now(),
      expectedJobId,
      requestKey,
    );
    if (claimed.kind === 'unavailable') throw storageError(claimed);
    // The same key again is the same run: answered as it stands, never
    // started a second time.
    if (claimed.kind === 'replayed')
      return claimed.run
        ? this.replayedManualReceipt({ run: claimed.run })
        : {
            outcome: 'indeterminate',
            message: `Job '${target}' was already admitted; observe its exact run.`,
          };
    if (claimed.kind === 'key-expired')
      throw new SchedulerRequestKeyExpiredError();
    if (claimed.kind === 'not-found')
      throw new SchedulerJobNotFoundError(target);
    if (claimed.kind === 'busy')
      throw new Error(`Job '${target}' is already running`);
    return this.executeManualClaim(target, claimed.receipt);
  }

  startWebhookEvent(target: string, admission: SchedulerWebhookAdmission) {
    if (this.stopping) throw new Error('Scheduler is stopping');
    const refused = this.jobRefusal();
    const claimed = this.ledger.claimManual(
      target,
      Date.now(),
      undefined,
      undefined,
      {
        ...admission,
        allows: (job) => refused?.(job) === undefined && admission.allows(job),
      },
    );
    if (claimed.kind === 'unavailable') throw storageError(claimed);
    if (claimed.kind === 'busy') return { outcome: 'busy' } as const;
    if (claimed.kind !== 'claimed') return;
    const { receipt } = claimed;
    const runId = createScheduleRunId(
      this.id,
      receipt.job.name,
      `${receipt.id}-${receipt.attempt}`,
    );
    this.executeInBackground(receipt);
    return { outcome: 'started', runId } as const;
  }

  prepareStarterManualIntent(operationId: string): PreparedStarterScheduledRun {
    const now = Date.now();
    const job: StoredSchedulerJob = {
      name: STARTER_SCHEDULED_CHECK_JOB_NAME,
      schedule: { kind: 'every', everyMs: SCHEDULER_STARTER_CHECK_EVERY_MS },
      prompt: SCHEDULER_STARTER_CHECK_PROMPT,
      agent: 'station',
      enabled: false,
      retryCount: 0,
      createdAt: new Date(now).toISOString(),
    };
    const claimed = this.ledger.claimStarterManualIntent(operationId, job, now);
    if (claimed.kind === 'unavailable')
      throw new StarterScheduledCheckPrepareError(
        claimed.reason === 'corrupt' ? 'corrupt' : 'unavailable',
        claimed.reason !== 'corrupt',
        claimed.reason === 'corrupt'
          ? 'Scheduled-check storage is corrupt.'
          : 'Scheduled-check storage is unavailable.',
      );
    if (claimed.kind === 'not-found')
      throw new StarterScheduledCheckPrepareError(
        'unavailable',
        true,
        'Scheduled-check Starter job is unavailable.',
      );
    if (claimed.kind === 'busy')
      throw new StarterScheduledCheckPrepareError(
        'busy',
        true,
        'Scheduled-check Starter job is already running.',
      );
    if (claimed.kind === 'capacity')
      throw new StarterScheduledCheckPrepareError(
        'capacity',
        false,
        'Scheduled-check Starter intent capacity is full.',
      );
    if (claimed.kind === 'conflict')
      throw new StarterScheduledCheckPrepareError(
        'collision',
        false,
        'The canonical scheduled-check job name is already in use.',
      );
    if (claimed.kind === 'invalid')
      throw new StarterScheduledCheckPrepareError(
        'invalid',
        false,
        'Scheduled-check Starter identity is invalid.',
      );
    if (claimed.kind === 'replayed')
      return {
        replayed: true,
        completion: schedulerLogCompletion(claimed.run),
        reference: {
          kind: 'receipt',
          owner: 'scheduler-run',
          id: createScheduleRunId(this.id, claimed.run.job, claimed.run.id),
        },
        receipt: this.replayedManualReceipt(claimed),
      };
    const runId = createScheduleRunId(
      this.id,
      claimed.receipt.job.name,
      `${claimed.receipt.id}-${claimed.receipt.attempt}`,
    );
    let activation: Promise<SchedulerManualRunReceipt> | undefined;
    let activationStarted = false;
    const starterReceipt = this.starterManualReceipt(
      operationId,
      claimed.receipt,
    );
    return {
      replayed: claimed.replayed,
      completion: 'running',
      reference: { kind: 'receipt', owner: 'scheduler-run', id: runId },
      receipt: {
        outcome: 'indeterminate',
        message:
          'Scheduled-check Starter is durably prepared and awaiting activation.',
        runId,
      },
      activate: () => {
        activationStarted = true;
        activation ??= this.executeManualClaim(
          STARTER_SCHEDULED_CHECK_JOB_NAME,
          starterReceipt,
          true,
        );
        return activation;
      },
      releaseUnstarted: () =>
        activationStarted
          ? { kind: 'stale' }
          : this.ledger.releaseStarterManualIntent(
              operationId,
              claimed.receipt.id,
            ),
    };
  }

  private async executeManualClaim(
    target: string,
    receipt: SchedulerDispatchReceipt,
    starter = false,
  ): Promise<SchedulerManualRunReceipt> {
    const result = await this.executeJob(receipt);
    const runId = createScheduleRunId(this.id, receipt.job.name, result.logId);
    if (result.outcome === 'completed') {
      return {
        outcome: 'completed',
        message: `Job '${target}' completed`,
        runId,
      };
    }
    return {
      outcome:
        starter && result.outcome === 'deferred'
          ? 'failed'
          : result.outcome === 'deferred'
            ? 'deferred'
            : result.outcome === 'refused'
              ? starter
                ? 'failed'
                : 'refused'
              : result.outcome === 'failed' || result.outcome === 'not-invoked'
                ? 'failed'
                : 'indeterminate',
      message: `Job '${target}' ${result.outcome}: ${result.error ?? 'scheduler receipt unavailable'}`,
      ...(result.outcome === 'deferred' ? {} : { runId }),
    };
  }

  private starterManualReceipt(
    operationId: string,
    receipt: SchedulerDispatchReceipt,
  ): SchedulerDispatchReceipt {
    return Object.freeze({
      ...receipt,
      releaseDeferred: () => {
        const outcome = this.ledger.recordStarterNotInvoked(
          operationId,
          receipt.id,
          {
            completedAt: new Date().toISOString(),
            error: 'Scheduled-check Starter was deferred before invocation.',
          },
        );
        if (outcome.kind === 'unavailable') return outcome;
        return outcome.kind === 'stale' || outcome.kind === 'invalid'
          ? ({ kind: 'stale' } as const)
          : ({ kind: 'applied' } as const);
      },
    });
  }

  private replayedManualReceipt(replayed: {
    readonly run: SchedulerLogEntry;
  }): SchedulerManualRunReceipt {
    const run = replayed.run;
    const runId = createScheduleRunId(this.id, run.job, run.id);
    if (run.state === 'running')
      return {
        outcome: 'indeterminate',
        message: `Job '${run.job}' was already admitted; observe its exact run.`,
        runId,
      };
    if (run.success)
      return {
        outcome: 'completed',
        message: `Job '${run.job}' completed`,
        runId,
      };
    return {
      outcome: run.state === 'indeterminate' ? 'indeterminate' : 'failed',
      message: `Job '${run.job}' ${run.state ?? 'failed'}: ${run.error ?? 'scheduler receipt unavailable'}`,
      runId,
    };
  }

  async enableJob(target: string, expectedJobId?: string): Promise<void> {
    await this.editJob(target, { enabled: true }, expectedJobId);
  }
  async disableJob(target: string, expectedJobId?: string): Promise<void> {
    await this.editJob(target, { enabled: false }, expectedJobId);
  }

  async getJobLogs(target: string, count = 20): Promise<SchedulerLogEntry[]> {
    const terminal = this.requireRead(this.ledger.logs(target, count));
    const active = this.requireRead(this.ledger.runningLogs(target));
    return [...terminal, ...active]
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
      .slice(-count);
  }

  async listRunLogs(): Promise<SchedulerLogEntry[]> {
    return [
      ...this.requireRead(this.ledger.allLogs()),
      ...this.requireRead(this.ledger.runningLogs()),
    ].sort((left, right) => left.startedAt.localeCompare(right.startedAt));
  }

  async readRunFile(path: string): Promise<string> {
    return this.requireRead(this.ledger.readOutput(path));
  }

  async getStats(): Promise<SchedulerProviderStats> {
    return this.requireRead(this.ledger.stats());
  }

  readRowIssues() {
    return this.requireRead(this.ledger.rowIssues());
  }

  async getStatus(): Promise<SchedulerProviderStatus> {
    const tickAge = this.lastTickAt ? Date.now() - this.lastTickAt : null;
    return {
      running: this.timer !== null,
      jobCount: this.requireRead(this.ledger.list()).length,
      lastTickAt: this.lastTickAt
        ? new Date(this.lastTickAt).toISOString()
        : null,
      healthy:
        this.timer !== null && (tickAge === null || tickAge < HEALTH_WINDOW_MS),
    };
  }

  subscribe(send: (data: string) => void): () => void {
    return this.sse.subscribe(send);
  }

  private requireRead<T>(outcome: SchedulerReadOutcome<T>): T {
    if (outcome.kind === 'unavailable') throw storageError(outcome);
    return outcome.value;
  }

  private observe(effect: () => void): void {
    try {
      effect();
    } catch {
      // Durable receipt transitions are authoritative over diagnostic fan-out.
    }
  }
}

function schedulerLogCompletion(
  run: SchedulerLogEntry,
): PreparedStarterScheduledRun['completion'] {
  if (run.state === 'running') return 'running';
  if (run.success) return 'completed';
  return run.state === 'indeterminate' ? 'indeterminate' : 'failed';
}

function waitForRetry(delayMs: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (elapsed: boolean) => {
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(elapsed);
    };
    const onAbort = () => finish(false);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(true), delayMs);
  });
}
