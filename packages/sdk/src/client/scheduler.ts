/** Canonical React-free client for every operator scheduler operation. */

import type {
  AddJobOpts,
  SchedulerCreateResponse,
  SchedulerJob,
  SchedulerLogEntry,
  SchedulerManualRunReceipt,
  SchedulerMutationResponse,
  SchedulerProviderInfo,
  SchedulerStats,
  SchedulerStatus,
  UpdateJobOpts,
} from '@kontourai/station-contracts/scheduler';

export type {
  ExternalMonitorConfig,
  ExternalMonitorDecision,
  ExternalMonitorObservation,
  ExternalMonitorState,
} from '@kontourai/station-contracts/external-monitor';

import { envelopeError } from './api-error-message';
import { hasCapability } from './capability';
import {
  type ClientRequestOptions,
  getJson,
  mutateJson,
  StationHttpError,
} from './http';
import { readPublicStationCapabilities } from './publicStationCapabilities';
import { rethrowDeadline } from './request-deadline';

interface SchedulerEnvelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
  outcome?: unknown;
}

function isSchedulerManualRunReceipt(
  value: unknown,
): value is SchedulerManualRunReceipt {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { message?: unknown }).message === 'string' &&
    typeof (value as { runId?: unknown }).runId === 'string' &&
    (value as { runId: string }).runId.trim().length > 0 &&
    ['completed', 'failed', 'indeterminate', 'refused'].includes(
      (value as { outcome?: unknown }).outcome as string,
    )
  );
}

function manualRunPayload(value: unknown): {
  output: string | undefined;
  receipt: SchedulerManualRunReceipt | undefined;
} {
  if (typeof value !== 'object' || value === null) {
    return { output: undefined, receipt: undefined };
  }
  const data = value as { output?: unknown; receipt?: unknown };
  return {
    output: typeof data.output === 'string' ? data.output : undefined,
    // Also accept the short-lived receipt-only response emitted by Station
    // versions between the legacy and additive shapes.
    receipt: isSchedulerManualRunReceipt(data.receipt)
      ? data.receipt
      : isSchedulerManualRunReceipt(value)
        ? value
        : undefined,
  };
}

export type SchedulerManualRunObservation =
  | Readonly<{ kind: 'run'; receipt: SchedulerManualRunReceipt }>
  | Readonly<{
      kind: 'unavailable';
      reason: 'missing_or_invalid_run_receipt';
    }>;

export type SchedulerManualRunReceiptResult =
  | Readonly<{
      kind: 'received';
      output: string;
      receipt: SchedulerManualRunReceipt;
    }>
  | Readonly<{
      kind: 'observation-unavailable';
      output: string;
      reason: 'missing_or_invalid_run_receipt';
    }>;

/**
 * The run errors below are built from the `StationHttpError` the envelope
 * helper made of the response (#2708), so each keeps the observed status, the
 * server's `details` and `Retry-After` beside its own fixed `code`. Their
 * constructors take that error rather than a message: a message argument is
 * how a fetcher used to drop everything but the text.
 */

/** A manual scheduler run may have invoked its provider; never retry it automatically. */
export class SchedulerRunIndeterminateError extends StationHttpError {
  override readonly code = 'scheduler_run_indeterminate';
  readonly outcome = 'indeterminate' as const;
  readonly retryable = false as const;

  constructor(
    failure: StationHttpError,
    readonly observation: SchedulerManualRunObservation,
  ) {
    super(failure.status, failure.message, failure);
    this.name = 'SchedulerRunIndeterminateError';
  }

  /** Present only when the server supplied a valid, exact run identity. */
  get receipt(): SchedulerManualRunReceipt | undefined {
    return this.observation.kind === 'run'
      ? this.observation.receipt
      : undefined;
  }
}

/** A manual scheduler run failed definitely; its exact run remains observable. */
export class SchedulerRunFailedError extends StationHttpError {
  override readonly code = 'scheduler_run_failed';
  readonly outcome = 'failed' as const;

  constructor(
    failure: StationHttpError,
    readonly receipt: SchedulerManualRunReceipt & { outcome: 'failed' },
  ) {
    super(failure.status, failure.message, failure);
    this.name = 'SchedulerRunFailedError';
  }
}

/**
 * The scheduler service **answered**, and the answer was a failure.
 *
 * The point of this class is the distinction a caller cannot otherwise draw.
 * `unwrapSchedulerResponse` is the only thing in this client that constructs
 * one, and it does so only while holding a `Response`, so a
 * `SchedulerResponseError` arriving from a scheduler fetcher means a response
 * was observed. Anything else it can throw (a `TypeError: Failed to fetch`, a
 * `StationRequestTimeoutError`) means no response was observed. Callers
 * therefore derive "the server is unreachable" rather than assuming it — see
 * `src-ui/src/views/schedule/utils.ts`'s `describeSchedulerFailure`, which
 * exists because `ScheduleView` used to print "check that the server is
 * running" over a fully-answered HTTP 500 (station#3252).
 *
 * `detail` is the body's own `error` text, and is `undefined` precisely when
 * the body carried no explanation. That is a computed distinction, not a
 * string match against this file's fallback copy: a consumer can say what the
 * server said without having to recognise the message we invented when it
 * said nothing.
 *
 * `status` is the observed response status verbatim, which may legitimately be
 * 200: the scheduler routes can answer `{success:false, error}` with a 2xx, and
 * that is still an answer. Do not read `status` as "non-2xx".
 *
 * It is built from the `StationHttpError` the envelope helper made of the
 * response (#2708), so the server's `code` (a station-control authority
 * refusal, #2377), `details` and `Retry-After` survive too.
 */
export class SchedulerResponseError extends StationHttpError {
  constructor(
    failure: StationHttpError,
    readonly detail: string | undefined,
  ) {
    super(failure.status, failure.message, failure);
    this.name = 'SchedulerResponseError';
  }
}

/** The body's own non-empty string `error` — `SchedulerResponseError.detail`. */
function stringDetail(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** A manual run was intentionally refused before provider invocation. */
export class SchedulerRunRefusedError extends StationHttpError {
  override readonly code = 'scheduler_run_refused';
  readonly outcome = 'refused' as const;
  readonly retryable = true as const;

  constructor(
    failure: StationHttpError,
    readonly receipt: SchedulerManualRunReceipt & { outcome: 'refused' },
  ) {
    super(failure.status, failure.message, failure);
    this.name = 'SchedulerRunRefusedError';
  }
}

/**
 * `#167 Wave 3` correction: the real scheduler routes (`src-server/routes/operations/scheduler.ts`)
 * pair every failure with both a non-2xx HTTP status *and* a
 * `{success:false, error}` body. The original version of this function
 * checked `response.ok` before parsing the body and discarded the body's
 * `error` text in favor of a generic `Scheduler API error: <status>` message
 * whenever the status was non-2xx — losing information every sibling
 * fetcher (`client/projects.ts`'s `unwrapOrThrow`, `client/http.ts`'s
 * `readEnvelopeOrThrow`) preserves. Discovered via Wave 3's
 * characterization-tests-first migration of `station-control-operations-tools.ts`'s
 * `list_jobs`/`add_job`/`run_job` (which reconstructs the original
 * `{success,error}` envelope from this function's thrown error) — parsing
 * the body first and preferring its `error` field keeps that reconstruction
 * byte-identical to the pre-migration raw-forwarding behavior. No existing
 * test pinned the old generic-message shape (verified by grep — nothing
 * outside this file called `listJobs`/`createJob`/`runJob` before Wave 3).
 */
async function unwrapSchedulerResponse<T>(response: Response): Promise<T> {
  const fallback = `Scheduler API error: ${response.status}`;
  let result: SchedulerEnvelope<T> | null = null;
  try {
    result = (await response.json()) as SchedulerEnvelope<T>;
  } catch (error) {
    rethrowDeadline(error);
    // The body was unreadable, but a response still arrived: keep the status
    // so callers can tell this apart from never having reached the server.
    throw new SchedulerResponseError(
      envelopeError(response, undefined, fallback),
      undefined,
    );
  }
  if (!response.ok || !result.success) {
    if (
      result.code === 'scheduler_run_indeterminate' &&
      result.outcome === 'indeterminate'
    ) {
      const receipt = manualRunPayload(result.data).receipt;
      throw new SchedulerRunIndeterminateError(
        envelopeError(response, result, 'Scheduler run may have started.'),
        receipt?.outcome === 'indeterminate'
          ? { kind: 'run', receipt }
          : { kind: 'unavailable', reason: 'missing_or_invalid_run_receipt' },
      );
    }
    const failedReceipt = manualRunPayload(result.data).receipt;
    // The receipt's own sentence is the fallback when the body says nothing.
    if (failedReceipt?.outcome === 'refused') {
      const failure = envelopeError(response, result, failedReceipt.message);
      throw new SchedulerRunRefusedError(
        failure,
        failedReceipt as SchedulerManualRunReceipt & { outcome: 'refused' },
      );
    }
    if (failedReceipt?.outcome === 'failed') {
      const failure = envelopeError(response, result, failedReceipt.message);
      throw new SchedulerRunFailedError(
        failure,
        failedReceipt as SchedulerManualRunReceipt & { outcome: 'failed' },
      );
    }
    // `result` is an UNCHECKED cast of the parsed body, so `error` being a
    // string is declared and not computed. The runtime's own auth boundary
    // answers 401/403/429 and the containment 500 with an OBJECT there
    // (`{ code: 'insufficient_scope' }`), and interpolating that into the
    // banner renders "[object Object]" — a detail that explains nothing, in a
    // change whose whole rule is that the copy may only say what the error
    // proves (station#3252 review). The error itself still carries that
    // object's `code`.
    const detail = stringDetail(result.error);
    throw new SchedulerResponseError(
      envelopeError(response, result, fallback),
      detail,
    );
  }
  return result.data as T;
}

/** `GET /scheduler/jobs` — list scheduled jobs. */
export async function listJobs(
  apiBase: string,
  opts?: ClientRequestOptions,
  weekStart?: string,
  displayZone?: string,
): Promise<SchedulerJob[]> {
  const suffix =
    weekStart === undefined
      ? ''
      : `?${new URLSearchParams({ weekStart, ...(displayZone ? { displayZone } : {}) })}`;
  const response = await getJson(`${apiBase}/scheduler/jobs${suffix}`, opts);
  return unwrapSchedulerResponse<SchedulerJob[]>(response);
}

/** `GET /scheduler/providers` — list scheduler providers. */
export async function listSchedulerProviders(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<SchedulerProviderInfo[]> {
  return unwrapSchedulerResponse<SchedulerProviderInfo[]>(
    await getJson(`${apiBase}/scheduler/providers`, opts),
  );
}

/** `GET /scheduler/stats` — read aggregate scheduler statistics. */
export async function getSchedulerStats(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<SchedulerStats> {
  return unwrapSchedulerResponse<SchedulerStats>(
    await getJson(`${apiBase}/scheduler/stats`, opts),
  );
}

/** `GET /scheduler/status` — read provider health. */
export async function getSchedulerStatus(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<SchedulerStatus> {
  return unwrapSchedulerResponse<SchedulerStatus>(
    await getJson(`${apiBase}/scheduler/status`, opts),
  );
}

/** `GET /scheduler/jobs/preview-schedule` — preview cron occurrences. */
export async function previewSchedule(
  apiBase: string,
  cron: string,
  count?: number,
  /**
   * #1536 R2: `timezone` rides on the EXISTING options parameter rather than
   * taking a new positional slot. An earlier cut inserted it fourth, ahead of
   * `opts` — so an external `previewSchedule(base, cron, 5, { signal })` sent
   * `timezone=[object Object]` and silently lost its abort signal. This is the
   * shape the SDK already uses when one more query param joins an optioned call
   * (`getSessionInventoryGroupPage`'s `continuation`,
   * `listSessionOutputs`'s `cursor`/`limit`).
   *
   * `timezone` is the IANA zone the expression is written in. Omitted = UTC,
   * which is what the scheduler does with an unzoned schedule (#1536 D1).
   */
  options?: ClientRequestOptions & { timezone?: string },
): Promise<string[]> {
  const query = new URLSearchParams({ cron });
  if (count !== undefined) query.set('count', String(count));
  if (options?.timezone) query.set('timezone', options.timezone);
  return unwrapSchedulerResponse<string[]>(
    await getJson(
      `${apiBase}/scheduler/jobs/preview-schedule?${query.toString()}`,
      options,
    ),
  );
}

/** `GET /scheduler/jobs/:target/logs` — read exact job receipts. */
export async function getJobLogs(
  apiBase: string,
  target: string,
  options: Readonly<{ count?: number; providerId?: string }> = {},
  opts?: ClientRequestOptions,
): Promise<SchedulerLogEntry[]> {
  const query = new URLSearchParams();
  if (options.count !== undefined) query.set('count', String(options.count));
  if (options.providerId) query.set('providerId', options.providerId);
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  return unwrapSchedulerResponse<SchedulerLogEntry[]>(
    await getJson(
      `${apiBase}/scheduler/jobs/${encodeURIComponent(target)}/logs${suffix}`,
      opts,
    ),
  );
}

/**
 * A create or update that names a check script was not sent, because the
 * Station does not say it runs them. Nothing was stored.
 */
export class SchedulerCheckUnsupportedError extends Error {
  readonly code = 'check_scripts_unsupported' as const;
  readonly persisted = false as const;

  constructor(answered: boolean) {
    super(
      answered
        ? 'This Station cannot run check scripts, so nothing was saved. Update Station and try again.'
        : 'Could not confirm that this Station runs check scripts, so nothing was saved. Try again.',
    );
    this.name = 'SchedulerCheckUnsupportedError';
  }
}

/**
 * An older Station drops `check` and still answers success, and would then
 * start the agent on every run. So a body that names one, or removes one, is
 * sent only to a Station that advertises `scheduledCheckScripts` now.
 */
async function assertCheckSupported(
  apiBase: string,
  body: Pick<UpdateJobOpts, 'check'>,
): Promise<void> {
  if (body.check === undefined) return;
  const handshake = await readPublicStationCapabilities(apiBase);
  if (!handshake || !hasCapability(handshake, 'scheduledCheckScripts'))
    throw new SchedulerCheckUnsupportedError(handshake !== undefined);
}

/**
 * `POST /scheduler/jobs` — create a scheduled job. The answer's `name` is the
 * slug it was stored under (absent from an older host).
 */
export async function createJob(
  apiBase: string,
  body: AddJobOpts,
  opts?: ClientRequestOptions,
): Promise<SchedulerCreateResponse> {
  await assertCheckSupported(apiBase, body);
  if (body.enabled === false) {
    const providers = await listSchedulerProviders(apiBase, opts);
    const provider = providers.find(
      ({ id }) => id === (body.provider || 'built-in'),
    );
    if (!provider?.capabilities.includes('create-paused'))
      throw new Error(
        'This Station cannot create a paused automation with the selected scheduler. Update Station or choose a supported scheduler.',
      );
  }
  const response = await mutateJson(
    `${apiBase}/scheduler/jobs`,
    'POST',
    opts,
    body,
  );
  return unwrapSchedulerResponse<SchedulerCreateResponse>(response);
}

/** `PUT /scheduler/jobs/:target` — update a scheduled job. */
export async function updateJob(
  apiBase: string,
  target: string,
  body: UpdateJobOpts,
  opts?: ClientRequestOptions,
  jobId?: string,
): Promise<SchedulerMutationResponse> {
  await assertCheckSupported(apiBase, body);
  const query = jobId === undefined ? '' : `?${new URLSearchParams({ jobId })}`;
  return unwrapSchedulerResponse<SchedulerMutationResponse>(
    await mutateJson(
      `${apiBase}/scheduler/jobs/${encodeURIComponent(target)}${query}`,
      'PUT',
      opts,
      body,
    ),
  );
}

async function mutateJobAction(
  apiBase: string,
  target: string,
  action: 'enable' | 'disable',
  opts?: ClientRequestOptions,
  jobId?: string,
): Promise<unknown> {
  const query = jobId === undefined ? '' : `?${new URLSearchParams({ jobId })}`;
  return unwrapSchedulerResponse<unknown>(
    await mutateJson(
      `${apiBase}/scheduler/jobs/${encodeURIComponent(target)}/${action}${query}`,
      'PUT',
      opts,
    ),
  );
}

export function enableJob(
  apiBase: string,
  target: string,
  opts?: ClientRequestOptions,
  jobId?: string,
): Promise<unknown> {
  return mutateJobAction(apiBase, target, 'enable', opts, jobId);
}

export function disableJob(
  apiBase: string,
  target: string,
  opts?: ClientRequestOptions,
  jobId?: string,
): Promise<unknown> {
  return mutateJobAction(apiBase, target, 'disable', opts, jobId);
}

/** Explicitly clears a terminal monitor state; generic save/enable never does. */
export async function restartJobMonitor(
  apiBase: string,
  target: string,
  opts?: ClientRequestOptions,
): Promise<SchedulerMutationResponse> {
  return unwrapSchedulerResponse<SchedulerMutationResponse>(
    await mutateJson(
      `${apiBase}/scheduler/jobs/${encodeURIComponent(target)}/monitor/restart`,
      'POST',
      opts,
    ),
  );
}

export async function resolveIndeterminateJobMonitor(
  apiBase: string,
  target: string,
  evidence: {
    triggerId: string;
    action: 'resolve';
  },
  opts?: ClientRequestOptions,
): Promise<SchedulerMutationResponse> {
  return unwrapSchedulerResponse<SchedulerMutationResponse>(
    await mutateJson(
      `${apiBase}/scheduler/jobs/${encodeURIComponent(target)}/monitor/resolve`,
      'POST',
      opts,
      evidence,
    ),
  );
}

/** `DELETE /scheduler/jobs/:target` — delete a scheduled job. */
export async function deleteJob(
  apiBase: string,
  target: string,
  opts?: ClientRequestOptions,
): Promise<unknown> {
  return unwrapSchedulerResponse<unknown>(
    await mutateJson(
      `${apiBase}/scheduler/jobs/${encodeURIComponent(target)}`,
      'DELETE',
      opts,
    ),
  );
}

/**
 * `POST /scheduler/jobs/:target/run` — run a job immediately. With a
 * `requestKey` (the fourth argument, after the request options), a Station
 * that replays keys answers a second request under the same key with the
 * first run, and starts no other. `jobId`, the job's immutable id, makes the
 * Station refuse the key (409 `request_key_job_mismatch`, `persisted: false`)
 * when the name now belongs to another job.
 */
export async function runJob(
  apiBase: string,
  target: string,
  opts?: ClientRequestOptions,
  requestKey?: string,
  jobId?: string,
): Promise<unknown> {
  const response = await mutateJson(
    `${apiBase}/scheduler/jobs/${encodeURIComponent(target)}/run`,
    'POST',
    opts,
    requestKey === undefined
      ? undefined
      : { requestKey, ...(jobId === undefined ? {} : { jobId }) },
  );
  return unwrapSchedulerResponse<unknown>(response);
}

/**
 * Receipt-aware manual run. This is additive to `runJob`: it accepts both
 * legacy `{output}` servers and current `{output,receipt}` servers, making
 * client/server version skew explicit instead of inventing a run identity.
 */
export async function runJobWithReceipt(
  apiBase: string,
  target: string,
  opts?: ClientRequestOptions,
): Promise<SchedulerManualRunReceiptResult> {
  const data = await runJob(apiBase, target, opts);
  const { output, receipt } = manualRunPayload(data);
  const renderedOutput = output ?? receipt?.message;
  if (renderedOutput === undefined) {
    throw new Error('Scheduler run response did not contain output');
  }
  if (receipt?.outcome === 'completed') {
    return { kind: 'received', output: renderedOutput, receipt };
  }
  return {
    kind: 'observation-unavailable',
    output: renderedOutput,
    reason: 'missing_or_invalid_run_receipt',
  };
}

/**
 * Submit a separate, single-use rehearsal. The caller supplies a safe probe
 * prompt and an opaque attempt id, never the production prompt or job name.
 * This runs a real agent under its usual grants. It is not a sandbox.
 */
export async function scheduleRehearsal(
  apiBase: string,
  probe: Readonly<{
    attempt: string;
    agent: string;
    displayName: string;
    prompt: string;
    timeMs: number;
    dedicated: boolean;
  }>,
  opts?: ClientRequestOptions,
): Promise<{ name: string; jobId: string }> {
  if (
    !/^[a-z0-9-]{12,48}$/.test(probe.attempt) ||
    !probe.agent.trim() ||
    !probe.prompt.trim()
  )
    throw new Error(
      'A rehearsal needs a unique attempt, an agent and a probe prompt.',
    );
  const name = `rehearsal-${probe.attempt}`;
  const { providers } = await getSchedulerStatus(apiBase, opts);
  const builtin = providers['built-in'];
  if (!builtin?.running || builtin.healthy === false)
    throw new Error('The built-in scheduler is unavailable.');
  const body: AddJobOpts = {
    name,
    requestKey: name,
    agent: probe.agent,
    prompt: probe.prompt,
    displayName: probe.displayName,
    schedule: { kind: 'at', timeMs: probe.timeMs, deleteAfterRun: true },
    ...(probe.dedicated
      ? { target: { kind: 'dedicated', agent: probe.agent } }
      : {}),
  };
  await createJob(apiBase, body, opts);
  const job = (await listJobs(apiBase, opts)).find(
    (j) => j.name === name && j.provider === 'built-in',
  );
  const jobId = job?.unattendedPrincipal?.jobId;
  if (
    !jobId ||
    !job ||
    job.ownerNeeded ||
    job.monitor ||
    job.projectId ||
    job.eventTrigger ||
    job.agent !== probe.agent ||
    job.prompt !== probe.prompt ||
    job.schedule?.kind !== 'at' ||
    job.schedule.timeMs !== probe.timeMs ||
    (probe.dedicated
      ? job.target?.kind !== 'dedicated' ||
        job.target.agent !== probe.agent ||
        job.target.workspace
      : job.target)
  )
    throw new Error('Check the rehearsal in Automations before trying again.');
  return { name, jobId };
}

/**
 * Only the named automatic run and independent, attempt-specific evidence
 * from the plugin can verify a rehearsal. Never infer tool use from output.
 */
export async function observeRehearsal(
  apiBase: string,
  probe: Readonly<{ name: string; jobId: string }>,
  verify: (receipt: SchedulerLogEntry) => Promise<boolean>,
  opts?: ClientRequestOptions,
): Promise<'pending' | 'failed' | 'unverified' | 'verified'> {
  const rows = await getJobLogs(
    apiBase,
    probe.name,
    { providerId: 'built-in' },
    opts,
  );
  const matches = rows.filter(
    (row) => row.jobId === probe.jobId && !row.manual,
  );
  if (matches.length !== 1) return 'unverified';
  const run = matches[0]!;
  if (run.state === 'running') return 'pending';
  if (run.state === 'indeterminate') return 'unverified';
  if (run.skipped || !run.success) return 'failed';
  if (!run.completedAt || run.state === 'failed') return 'unverified';
  return (await verify(run)) ? 'verified' : 'unverified';
}
