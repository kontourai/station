export type SchedulerCapability =
  | 'artifacts'
  | 'notifications'
  | 'daemon'
  | 'working-dir'
  | 'command'
  | 'create-paused'
  | 'proposal-approval-replay'
  /**
   * A create or a manual run sent again under the same `requestKey` is
   * answered with the first one, so a client may safely resend it after a
   * timeout. A Station without it ignores the key.
   */
  | 'request-key-replay'
  /**
   * This Station's computer can run a job's check script
   * (`SchedulerJobCheck`). A Station on Windows does not list it.
   */
  | 'check-scripts';

/**
 * The built-in scheduler's self-imposed automatic-execution ceiling. Published
 * here instead of buried in the runtime so consumers can explain deterministic
 * deferral and retry waiting. Explicit manual runs are exempt so an operator
 * can always act, but they are counted while active: automatic retries do not
 * add more work until total active invocations fall below the ceiling. The
 * limit never changes in response to host measurements.
 */
export const SCHEDULER_EXECUTION_LIMITS = {
  /**
   * Automatic jobs one Station process admits concurrently when no exempt
   * manual work is active. Four permits a modest burst of independent jobs;
   * changing it is an explicit contract change.
   */
  maxConcurrentJobs: 4,
  /**
   * Automations that run in a conversation, handing their turn over at once.
   * A separate pool: such a run holds a permit only until its turn is queued
   * on the conversation (or its dedicated conversation has started), never
   * while it waits for the turn to finish, so turns waiting on a person
   * cannot starve other jobs.
   */
  maxConcurrentConversationHandoffs: 4,
  /** Stable reason recorded when an occurrence defers or waits for a slot. */
  concurrencyDeferralReason: 'scheduler_concurrency_limit',
} as const;

/** Every lifecycle outcome emitted by the scheduler concurrency-limit metric. */
export const SCHEDULER_CONCURRENCY_DISPOSITIONS = [
  'waiting',
  'admitted',
  'stopped',
  'released',
  'indeterminate',
] as const;

export type SchedulerConcurrencyDisposition =
  (typeof SCHEDULER_CONCURRENCY_DISPOSITIONS)[number];

/** Definite wire-level outcomes of a scheduler concurrency deferral event. */
export type SchedulerDeferralDisposition = Extract<
  SchedulerConcurrencyDisposition,
  'waiting' | 'released'
>;

/** Provider-neutral schedule accepted by every operator surface. */
export type SchedulerSchedule =
  | Readonly<{ kind: 'cron'; expr: string; timezone?: string }>
  | Readonly<{ kind: 'every'; everyMs: number }>
  | Readonly<{ kind: 'at'; timeMs: number; deleteAfterRun?: boolean }>;

/**
 * Operator-facing scheduler verbs. API, SDK, CLI, and station-control MCP
 * must expose this exact lifecycle; transport-only events/webhooks are not
 * operator verbs and are intentionally excluded.
 */
export const SCHEDULER_OPERATOR_OPERATIONS = [
  'list',
  'providers',
  'stats',
  'status',
  'preview',
  'logs',
  'create',
  'update',
  'run',
  'enable',
  'disable',
  'delete',
] as const;

export type SchedulerOperatorOperation =
  (typeof SCHEDULER_OPERATOR_OPERATIONS)[number];

/** Stable adapter names used by parity ratchets and extension authors. */
export const SCHEDULER_OPERATOR_SURFACE: Readonly<
  Record<
    SchedulerOperatorOperation,
    Readonly<{ cli: string; mcp: string; method: string; path: string }>
  >
> = {
  list: {
    cli: 'list',
    mcp: 'list_jobs',
    method: 'GET',
    path: '/scheduler/jobs',
  },
  providers: {
    cli: 'providers',
    mcp: 'list_scheduler_providers',
    method: 'GET',
    path: '/scheduler/providers',
  },
  stats: {
    cli: 'stats',
    mcp: 'get_scheduler_stats',
    method: 'GET',
    path: '/scheduler/stats',
  },
  status: {
    cli: 'status',
    mcp: 'get_scheduler_status',
    method: 'GET',
    path: '/scheduler/status',
  },
  preview: {
    cli: 'preview',
    mcp: 'preview_schedule',
    method: 'GET',
    path: '/scheduler/jobs/preview-schedule',
  },
  logs: {
    cli: 'logs',
    mcp: 'get_job_logs',
    method: 'GET',
    path: '/scheduler/jobs/:target/logs',
  },
  create: {
    cli: 'create',
    mcp: 'add_job',
    method: 'POST',
    path: '/scheduler/jobs',
  },
  update: {
    cli: 'update',
    mcp: 'update_job',
    method: 'PUT',
    path: '/scheduler/jobs/:target',
  },
  run: {
    cli: 'run',
    mcp: 'run_job',
    method: 'POST',
    path: '/scheduler/jobs/:target/run',
  },
  enable: {
    cli: 'enable',
    mcp: 'enable_job',
    method: 'PUT',
    path: '/scheduler/jobs/:target/enable',
  },
  disable: {
    cli: 'disable',
    mcp: 'disable_job',
    method: 'PUT',
    path: '/scheduler/jobs/:target/disable',
  },
  delete: {
    cli: 'delete',
    mcp: 'delete_job',
    method: 'DELETE',
    path: '/scheduler/jobs/:target',
  },
};

export interface SchedulerFormField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'boolean';
  placeholder?: string;
  hint?: string;
}

/**
 * Where an automation's run lands. Absent on a job: the legacy behaviour, a
 * Station-engine turn whose output is written to the run's file.
 *
 * - `conversation`: an existing conversation. Each run is a framed Station
 *   turn queued on its inbox, so it runs on whatever engine that
 *   conversation runs on, under its normal approval mode.
 * - `dedicated`: a conversation the automation owns. The first run starts it
 *   with `agent` (and `workspace`, when given) and Station records its id in
 *   `conversationId`; every later run continues it like `conversation`.
 */
export type SchedulerAutomationTarget =
  | Readonly<{ kind: 'conversation'; conversationId: string }>
  | Readonly<{
      kind: 'dedicated';
      agent: string;
      workspace?: Readonly<{ kind: 'project'; projectSlug: string }>;
      /** Server-written once the first run has started the conversation. */
      conversationId?: string;
    }>;

/**
 * The conversation an automation target runs in, when it has one yet. A
 * dedicated target has none until its first run starts it.
 */
export function automationTargetConversationId(
  target: SchedulerAutomationTarget | undefined,
): string | undefined {
  return target?.conversationId;
}

/** Dedicated schedules retain their conversation while the Agent and workspace stay the same. */
export function sameDedicatedScheduleTarget(
  left: SchedulerAutomationTarget | undefined,
  right: SchedulerAutomationTarget | undefined,
): boolean {
  return (
    left?.kind === 'dedicated' &&
    right?.kind === 'dedicated' &&
    left.agent === right.agent &&
    left.workspace?.projectSlug === right.workspace?.projectSlug
  );
}

/**
 * Fixed policy for automations that target a conversation. Published so the
 * UI and docs can state the numbers instead of restating them.
 */
export const AUTOMATION_RUN_POLICY = {
  /**
   * Consecutive failed runs after which Station disables the automation and
   * sends one notification. A successful run resets the count.
   */
  fatigueFailureThreshold: 5,
  /**
   * A targeted run whose due occurrence is older than this when Station
   * claims it is recorded missed instead of run. Station only ever claims
   * the latest due occurrence, so an `every` schedule shorter than this is
   * never more than one interval late; this bounds the rest (cron, at, and
   * long intervals) after Station was off.
   */
  latenessCutoffMs: 6 * 60 * 60 * 1000,
  /** How long a targeted run waits for its turn to finish before settling. */
  turnDeadlineMs: 30 * 60 * 1000,
} as const;

/** The idempotency key a targeted run's turn is queued under. */
export function automationRunClientTurnId(runId: string): string {
  return `scheduler:${runId}`;
}

/**
 * Longest display name an automation may carry. The name a person reads is
 * plain words; the job's `name` stays the internal slug every route, run and
 * grant is keyed by, so renaming changes only this.
 */
export const SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS = 120;

/**
 * Characters a display name may not hold: controls, line and paragraph
 * separators, the bidi embedding, override and isolate controls (they
 * reorder what is shown), and the invisible fillers that make two names
 * look identical (zero-width space, word joiner, byte-order mark, soft
 * hyphen, combining grapheme joiner, Mongolian vowel separator, and the
 * interlinear annotation marks). Tag characters are refused too, so
 * subdivision flags (England, Scotland, Wales) are not accepted. Other
 * format characters stay allowed:
 * the zero-width non-joiner and joiner that Persian and Indic text and emoji
 * sequences need, and the left-to-right and right-to-left marks.
 */
const HIDDEN_OR_REORDERING =
  // U+034F is a combining mark, so it sits outside the class.
  /[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069\u200B\u2060\uFEFF\u00AD\u180E\uFFF9-\uFFFB\u{E0000}-\u{E007F}]|\u034F/u;

/**
 * Letters and symbols that draw nothing: the Hangul fillers and the braille
 * blank. A name made only of them reads as empty, so they do not count as
 * its visible character.
 */
const BLANK_GLYPHS = /[\u115F\u1160\u3164\uFFA0\u2800]/gu;

/**
 * Whether `value` (already trimmed) is a name a person can read: within the
 * length bound, with at least one letter, digit, symbol or punctuation mark,
 * and none of the characters that hide or reorder text.
 */
export function isSchedulerJobDisplayName(value: string): boolean {
  if (value.length === 0 || value.length > SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS)
    return false;
  if (HIDDEN_OR_REORDERING.test(value)) return false;
  return /[\p{L}\p{N}\p{S}\p{P}]/u.test(value.replace(BLANK_GLYPHS, ''));
}

/** Longest slug the scheduler derives from a display name. */
const SCHEDULER_JOB_SLUG_MAX_CHARS = 60;

/**
 * The slug a display name suggests: lowercase ASCII letters, digits and
 * hyphens. Accents are dropped ("Café crème" gives `cafe-creme`); a letter
 * with no ASCII decomposition is a word break ("Straße" gives `stra-e`). A
 * name with no ASCII letter or digit gives `automation-` and a short hash of
 * the name, so different such names do not compete for one slug. The
 * scheduler makes it unique (`schedulerJobSlugCandidates`).
 */
export function schedulerJobSlug(displayName: string): string {
  const slug = displayName
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SCHEDULER_JOB_SLUG_MAX_CHARS)
    .replace(/-+$/, '');
  if (slug) return slug;
  // FNV-1a over the UTF-16 code units: stable and dependency-free.
  let hash = 0x811c9dc5;
  for (let index = 0; index < displayName.length; index += 1) {
    hash ^= displayName.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `automation-${hash.toString(36)}`;
}

/**
 * How many slugs the scheduler tries for one display name before it refuses:
 * the base slug, then `-2` up to this many.
 */
export const SCHEDULER_JOB_SLUG_ATTEMPTS = 50;

/** The slugs tried for a display name, in order. */
export function schedulerJobSlugCandidates(displayName: string): string[] {
  const base = schedulerJobSlug(displayName);
  return [
    base,
    ...Array.from(
      { length: SCHEDULER_JOB_SLUG_ATTEMPTS - 1 },
      (_, index) => `${base}-${index + 2}`,
    ),
  ];
}

/**
 * The refusal code when a job's slug is taken: an explicit `name` another
 * job has, or a display name whose every candidate slug is taken.
 */
export const SCHEDULER_JOB_NAME_TAKEN = 'job_name_taken';

/**
 * How many of a job's latest runs the list read carries in
 * `SchedulerJob.recentOutcomes`.
 */
export const SCHEDULER_RECENT_OUTCOMES_LIMIT = 12;

/**
 * How one finished run ended, by occurrence (a run that retried is one):
 * `worked`, `failed`, `skipped` (a late occurrence recorded missed instead
 * of run, or a run whose check script was turned off under it, see
 * `SchedulerLogEntry.skipped`), `nothing-to-do` (the job's check
 * script ran and found nothing, so no agent started), or `unknown` (Station
 * cannot tell whether the run reached the engine).
 */
export type SchedulerRunOutcome =
  | 'worked'
  | 'failed'
  | 'skipped'
  | 'nothing-to-do'
  | 'unknown';

/**
 * A script Station runs on its own computer before a job starts an agent
 * (#6862), so a quiet run uses no tokens. Its exit code decides, and only
 * these two codes mean anything but failure:
 *
 * - `SCHEDULER_CHECK_EXIT.work` (0): there is work; the agent runs.
 * - `SCHEDULER_CHECK_EXIT.nothingToDo` (42): nothing to do; no agent runs.
 *   42, because common tools do not fail with it, so a tool's own error
 *   that ends the script is not read as a quiet run.
 *
 * Every other exit code, a signal, a timeout, too much output and a script
 * that cannot start are a failed run.
 */
export type SchedulerJobCheck = Readonly<{
  script: string;
  /** Seconds before the script is stopped; `SCHEDULER_CHECK_LIMITS` bounds it. */
  timeoutSecs?: number;
}>;

export const SCHEDULER_CHECK_EXIT = { work: 0, nothingToDo: 42 } as const;

export const SCHEDULER_CHECK_LIMITS = {
  scriptMaxChars: 8_000,
  defaultTimeoutSecs: 60,
  maxTimeoutSecs: 600,
  /** stdout and stderr together; a script that writes more is stopped. */
  maxOutputBytes: 64 * 1024,
} as const;

/** Whether a stored or received value is a check script within its limits. */
export function isSchedulerJobCheck(
  value: unknown,
): value is SchedulerJobCheck {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false;
  const { script, timeoutSecs, ...rest } = value as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    typeof script === 'string' &&
    script.trim().length > 0 &&
    script.length <= SCHEDULER_CHECK_LIMITS.scriptMaxChars &&
    !script.includes('\0') &&
    (timeoutSecs === undefined ||
      (Number.isInteger(timeoutSecs) &&
        (timeoutSecs as number) >= 1 &&
        (timeoutSecs as number) <= SCHEDULER_CHECK_LIMITS.maxTimeoutSecs))
  );
}

/** "1 second", "60 seconds": a check's time limit in words. */
export function checkTimeLimitText(timeoutSecs?: number): string {
  const secs = timeoutSecs ?? SCHEDULER_CHECK_LIMITS.defaultTimeoutSecs;
  return `${secs} second${secs === 1 ? '' : 's'}`;
}

/** What a job's check script decided for one run. */
export type SchedulerCheckRecord = Readonly<{
  outcome: 'work' | 'nothing-to-do' | 'failed';
  /** Why it failed; present only on `failed`. */
  reason?:
    | 'exit'
    | 'signal'
    | 'timeout'
    | 'output-limit'
    | 'could-not-start'
    | 'stopped';
  exitCode?: number;
  durationSecs: number;
}>;

export interface SchedulerJob {
  /** Internal slug: the identity routes, runs and stats are keyed by. */
  name: string;
  /** What a person calls it. Absent: show `name`. */
  displayName?: string;
  provider: string;
  cron?: string;
  schedule?: SchedulerSchedule;
  eventTrigger?: import('./inbound-webhook.js').InboundWebhookEventTrigger;
  prompt: string;
  agent?: string;
  /** Where each run lands; absent is a legacy Station-engine file run. */
  target?: SchedulerAutomationTarget;
  /**
   * #5070: the Project (`ProjectConfig.id`) the job belongs to. Each run is
   * a new Task in that Project, started for `agent` with the job's prompt as
   * its first message, so the Session gets the Task brief like any Task. No
   * run is claimed while the Project is paused or archived. Exclusive with
   * `target` and `monitor`. Set at create; it cannot move to another Project.
   */
  projectId?: string;
  /**
   * Server-recorded creator every run acts as (#2377 slice D: untargeted
   * jobs too; #5126: a Project job's Task too). Who may change or run a job
   * is decided by it for every job. Read-only.
   */
  createdBy?: Readonly<{ userId: string }>;
  /**
   * #2377 slice D: present when the job has no recorded owner (a job created
   * before owners were recorded, on a shared or hosted Station). Its runs
   * have no Station tools until a person re-creates it; a Project job's
   * runs start no Task at all (#5126). Read-only.
   */
  ownerNeeded?: string;
  /** Failed runs since the last success, newest first. Read-only. */
  consecutiveFailures?: number;
  /** When the last successful run completed. Read-only. */
  lastSuccessAt?: string;
  /**
   * The latest finished runs, oldest first, at most
   * `SCHEDULER_RECENT_OUTCOMES_LIMIT`; `more` says older ones exist. Absent
   * when the outcomes are not known to this reader (an older Station, or
   * runs it may not read). Read-only.
   */
  recentOutcomes?: Readonly<{
    outcomes: readonly SchedulerRunOutcome[];
    more: boolean;
  }>;
  /**
   * Present while Station keeps the job turned off because its last
   * `failures` runs failed (`AUTOMATION_RUN_POLICY.fatigueFailureThreshold`),
   * from `at` until a person turns it back on. Absent on a job a person
   * turned off. `reason` is the failure those runs shared, as each recorded
   * it: absent when they failed for different reasons, and on a pause stored
   * by an older Station. `reasonsDiffered` is whether those runs each
   * recorded a reason and the reasons were not all the same (true), or
   * agreed, or one recorded none (false); absent on a pause stored by an
   * older Station, where it is unknown. Both are additive and optional.
   * Read-only.
   */
  pausedItself?: Readonly<{
    failures: number;
    at: string;
    reason?: string;
    /** A diagnosis recorded by every failed run in the pause. */
    reasonCode?: SchedulerLogEntry['failureCode'];
    reasonsDiffered?: boolean;
  }>;
  enabled: boolean;
  retryCount?: number;
  retryDelaySecs?: number;
  lastRun?: string;
  nextRun?: string;
  /** Forecast for the requested week, in UTC. Omitted on normal list reads. */
  weekOccurrences?: { times: string[]; truncated: boolean };
  /** See {@link SchedulerJobCheck}. */
  check?: SchedulerJobCheck;
  /**
   * The check came from an earlier Station's file, not from a person allowed
   * to run commands here. The job is held until one saves its check again.
   * Read-only.
   */
  checkNeedsReview?: true;
  /** Read-only server-issued identity for an exact unattended-tool grant. */
  unattendedPrincipal?: { kind: 'scheduled-job'; jobId: string };
  /** Optional deterministic external observation run before an agent turn. */
  monitor?: import('./external-monitor').ExternalMonitorConfig;
  monitorState?: import('./external-monitor').ExternalMonitorState;
  [key: string]: unknown;
}

export interface SchedulerLogEntry {
  id: string;
  job: string;
  jobId?: string;
  /** Target captured at claim; null means a Station-engine run. Absent is legacy. */
  runTarget?: SchedulerAutomationTarget | null;
  startedAt: string;
  /** Exact recurring occurrence selected before the scheduler invoked an Adapter. */
  scheduledFor?: string;
  /** Wall-clock time at which Station claimed the occurrence. */
  firedAt?: string;
  completedAt?: string;
  success: boolean;
  durationSecs?: number;
  missedCount?: number;
  manual?: boolean;
  output?: string;
  error?: string;
  failureCode?: typeof import('./model-provider-ambiguous.js').MODEL_PROVIDER_AMBIGUOUS_CODE;
  attempt?: number;
  maxAttempts?: number;
  /** A claimed receipt is visible to RunService before its terminal entry. */
  state?: 'running' | 'completed' | 'failed' | 'indeterminate';
  /**
   * `late`: a targeted occurrence Station recorded missed instead of running
   * it, because it was older than `AUTOMATION_RUN_POLICY.latenessCutoffMs`.
   * Not a failure: it neither notifies nor counts toward fatigue.
   *
   * `nothing-to-do`: the job's check script found nothing, so no agent ran.
   * Not a failure either, and not a success of the agent: it leaves the
   * last successful run as it was, and of the failures before it clears only
   * those of the check script, which it proves works again.
   *
   * `held`: check scripts became unavailable after this attempt began, or its
   * job was changed or paused before a held retry, so no agent started;
   * `error` says why. Not a failure: it neither notifies
   * nor counts toward fatigue. A retry the run still has waits.
   */
  skipped?: 'late' | 'nothing-to-do' | 'held';
  /**
   * On a `running` receipt: why this retry is waiting and has not started, in
   * words. It starts once the reason is gone.
   */
  waitingFor?: string;
  /** What the job's check script decided, on a run that had one. */
  check?: SchedulerCheckRecord;
}

export interface AddJobOpts {
  /**
   * The slug. Omit it and give `displayName` to have the scheduler derive an
   * unused one (`schedulerJobSlugCandidates`); a slug given here that another
   * job has is refused (`SCHEDULER_JOB_NAME_TAKEN`).
   */
  name?: string;
  /** See {@link SchedulerJob.displayName}. */
  displayName?: string;
  provider?: string;
  cron?: string;
  schedule?: SchedulerSchedule;
  /** Server-only binding to an authenticated event source, with no timer. */
  eventTrigger?: import('./inbound-webhook.js').InboundWebhookEventTrigger;
  prompt: string;
  /** Whether automatic runs begin enabled. Defaults to true. */
  enabled?: boolean;
  agent?: string;
  target?: SchedulerAutomationTarget;
  /** See {@link SchedulerJob.projectId}. */
  projectId?: string;
  /** Server-only: the route records the admitted creator. */
  createdBy?: SchedulerAutomationCreator;
  /**
   * One key per submission. A create that repeats a key this creator already
   * used is answered with that first job and stores no second, so a create
   * that timed out can be retried without a duplicate.
   */
  requestKey?: string;
  trustAllTools?: boolean;
  retryCount?: number;
  retryDelaySecs?: number;
  monitor?: import('./external-monitor').ExternalMonitorConfig;
  /** See {@link SchedulerJobCheck}. Exclusive with `monitor`. */
  check?: SchedulerJobCheck;
  [key: string]: unknown;
}

/**
 * Who an automation acts as when it runs: the admitted creator, as the
 * create route resolved them. Replayed exactly, never strengthened.
 */
export type SchedulerAutomationCreator = Readonly<{
  userId: string;
  principal?: import('./principal').PrincipalRef;
  ownerAttribution?: 'verified-bound' | 'unattributed-agent';
}>;

export interface UpdateJobOpts {
  /** Renames the job for people; `null` removes it so `name` shows. */
  displayName?: string | null;
  cron?: string;
  schedule?: SchedulerSchedule;
  prompt?: string;
  agent?: string;
  /** `null` removes the target, returning the job to a legacy file run. */
  target?: SchedulerAutomationTarget | null;
  enabled?: boolean;
  trustAllTools?: boolean;
  retryCount?: number;
  retryDelaySecs?: number;
  /** `null` explicitly removes an existing monitor; omission leaves it alone. */
  monitor?: import('./external-monitor').ExternalMonitorConfig | null;
  /** `null` removes the check script; omission leaves it alone. */
  check?: SchedulerJobCheck | null;
  [key: string]: unknown;
}

export interface SchedulerProviderStats {
  jobs: {
    name: string;
    total: number;
    successes: number;
    failures: number;
    /** Over the runs that were meant to start an agent. */
    success_rate: number;
    /** Checks that found nothing to do; in none of the counts above. */
    nothing_to_do?: number;
    /** Runs held because check scripts were turned off; in none of the above. */
    held?: number;
  }[];
}

export interface SchedulerRowIssue {
  jobId: string;
  name: string;
  reason: 'invalid-json' | 'invalid-job';
}

export interface SchedulerProviderStatus {
  /** Available only to the Station operator. */
  rowIssues?: SchedulerRowIssue[];
  running: boolean;
  jobCount: number;
  lastTickAt?: string | null;
  healthy?: boolean;
}

export interface SchedulerProviderInfo {
  id: string;
  displayName: string;
  capabilities: string[];
  /**
   * With `request-key-replay`: how long, in milliseconds, a manual run's
   * request key is answered with the run it started. A client sends a run key
   * again only while it is younger than this (less a margin); a provider that
   * lists the capability without a window is never sent a run key again. A
   * create's key lives as long as its job and has no window.
   */
  requestKeyReplayMs?: number;
  formFields?: SchedulerFormField[];
}

export interface SchedulerStats {
  providers: Record<string, SchedulerProviderStats>;
  summary: { totalJobs: number; totalRuns: number; successRate: number };
}

export interface SchedulerStatus {
  providers: Record<
    string,
    SchedulerProviderStatus & { id: string; displayName: string }
  >;
}

export type SchedulerMutationResponse = Readonly<{ output: string }>;

/**
 * `POST /scheduler/jobs`'s answer. `name` is the slug the job was stored
 * under, which the scheduler picks when the create named none; a host
 * without `schedulerJobDisplayName` omits it.
 */
export type SchedulerCreateResponse = Readonly<{
  output: string;
  name?: string;
  /** Stable identity of a job created by exact proposal approval. */
  jobId?: string;
  /** The create repeated a request key and was answered with its first job. */
  replayed?: true;
}>;

/**
 * The truthful terminal result of an authenticated manual scheduler request.
 * `deferred` is a provider-only result meaning no provider effect started; it
 * does not promise that the provider retained the occurrence. The built-in
 * scheduler never defers an explicit manual run. `refused` is likewise
 * provider-only. `indeterminate` means a provider effect may have started and
 * callers must observe the associated run rather than issue an automatic
 * retry.
 */
export type SchedulerManualRunReceipt = Readonly<{
  outcome: 'completed' | 'deferred' | 'failed' | 'indeterminate' | 'refused';
  message: string;
  /**
   * Canonical `RunSummary.runId` for observation; never a claim capability.
   * Absent when no run row was written, including a provider deferral.
   */
  runId?: string;
  /** The check script found nothing to do, so a completed run had no agent. */
  skipped?: 'nothing-to-do';
}>;

/**
 * Additive successful manual-run HTTP payload. `output` is retained for
 * older Station CLI and SDK clients; `receipt` lets newer clients observe the
 * exact run without inferring one from a job name.
 */
export type SchedulerManualRunResponse = Readonly<{
  output: string;
  receipt: SchedulerManualRunReceipt;
}>;

export interface SchedulerEvent {
  event:
    | 'job.started'
    | 'job.completed'
    | 'job.failed'
    | 'job.retrying'
    | 'job.deferred'
    | 'job.missed'
    | 'monitor.observed'
    | 'monitor.actionable'
    | 'monitor.blocked'
    | 'monitor.terminal'
    | 'monitor.restarted'
    | 'monitor.resolved';
  job: string;
  provider?: string;
  id?: string;
  success?: boolean;
  /** On `job.completed`: the check found nothing to do; no agent ran. */
  skipped?: 'nothing-to-do';
  duration_secs?: number;
  artifact?: string | null;
  error?: string;
  attempt?: number;
  maxAttempts?: number;
  missedCount?: number;
  reason?: typeof SCHEDULER_EXECUTION_LIMITS.concurrencyDeferralReason;
  /** Waiting retries remain live; released occurrences are terminal. */
  disposition?: SchedulerDeferralDisposition;
  /** Bounded monitor outcome; no source body or secret material. */
  monitorOutcome?: import('./external-monitor').ExternalMonitorOutcome;
  monitorState?: import('./external-monitor').ExternalMonitorState;
}
