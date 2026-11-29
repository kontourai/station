import type { RunSummary } from '@kontourai/station-contracts/runs';
import {
  AUTOMATION_RUN_POLICY,
  type SchedulerJob,
  type SchedulerRunOutcome,
} from '@kontourai/station-contracts/scheduler';
import { describeProviderDefaultFailure } from '../../utils/providerDefaultFailure';

/** Runs the page's strip and log show. */
const AUTOMATION_PAGE_RUNS = 16;

/** The next runs the page lists. */
const NEXT_RUNS_SHOWN = 5;

/** What a run on the page is, in the strip's four shapes plus one in flight. */
type PageRunOutcome = SchedulerRunOutcome | 'running';

export interface AutomationRun {
  /** The run's own id, the key rows and `?run=` links use. */
  id: string;
  outcome: PageRunOutcome;
  startedAt: string;
  manual: boolean;
  durationSecs?: number;
  /** The recorded reason, for a run that did not work. */
  reason?: string;
  /** The chat this run's turn is in, when it ran in one. */
  conversationId?: string;
  /** The run, for the output it recorded. */
  run: RunSummary;
  /**
   * Every id a link may name this occurrence by: its newest attempt's run id,
   * log id and output id, and those of the attempts it superseded.
   */
  aliases: string[];
}

/** The ids one attempt answers to. */
function idsOf(run: RunSummary): string[] {
  const legacy = run.metadata?.legacyLogId;
  return [
    run.runId,
    ...(typeof legacy === 'string' ? [legacy] : []),
    ...(run.outputRef?.artifactId ? [run.outputRef.artifactId] : []),
  ];
}

/** A run's occurrence: its row id without the attempt suffix. */
function occurrenceOf(run: RunSummary): string {
  const logId =
    typeof run.metadata?.legacyLogId === 'string'
      ? run.metadata.legacyLogId
      : run.runId;
  const suffix = `-${run.attempt}`;
  return logId.endsWith(suffix) ? logId.slice(0, -suffix.length) : logId;
}

function outcomeOf(run: RunSummary): PageRunOutcome {
  if (run.metadata?.skipped === 'late') return 'skipped';
  if (run.status === 'completed') return 'worked';
  if (run.metadata?.schedulerState === 'indeterminate') return 'unknown';
  if (run.status === 'failed' || run.status === 'cancelled') return 'failed';
  return 'running';
}

function runConversationId(run: RunSummary): string | undefined {
  const target = run.metadata?.runTarget;
  if (typeof target !== 'object' || target === null) return undefined;
  const id = (target as { conversationId?: unknown }).conversationId;
  return typeof id === 'string' && id ? id : undefined;
}

/**
 * This automation's latest runs, newest first, one per occurrence (a run that
 * retried is one, decided by its newest attempt). The window is `limit`
 * finished runs: a run that is still going is listed too and takes no place
 * in it, so the strip keeps its full history while one runs.
 */
export function automationRuns(
  runs: readonly RunSummary[],
  job: Pick<SchedulerJob, 'name' | 'provider'>,
  limit = AUTOMATION_PAGE_RUNS,
): AutomationRun[] {
  const own = runs
    .filter(
      (run) =>
        run.source === 'schedule' &&
        run.sourceId === job.name &&
        run.providerId === job.provider,
    )
    .sort(
      (left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt),
    );
  const byOccurrence = new Map<string, AutomationRun>();
  const rows: AutomationRun[] = [];
  let finished = 0;
  for (const run of own) {
    const occurrence = occurrenceOf(run);
    const shown = byOccurrence.get(occurrence);
    if (shown) {
      // A superseded attempt: its ids still find the occurrence's row.
      shown.aliases.push(...idsOf(run));
      continue;
    }
    const outcome = outcomeOf(run);
    // The window is finished runs; an active receipt is still listed however
    // far back it sorts, so the scan goes on past the window for those.
    if (outcome !== 'running') {
      if (finished >= limit) continue;
      finished += 1;
    }
    const durationSecs = run.metadata?.durationSecs;
    const row: AutomationRun = {
      id: run.runId,
      outcome,
      startedAt: run.startedAt,
      manual: run.metadata?.manual === true,
      ...(typeof durationSecs === 'number' ? { durationSecs } : {}),
      ...(outcome === 'failed' || outcome === 'unknown'
        ? run.failureMessage
          ? { reason: run.failureMessage }
          : {}
        : {}),
      ...(runConversationId(run)
        ? { conversationId: runConversationId(run) }
        : {}),
      run,
      aliases: idsOf(run),
    };
    byOccurrence.set(occurrence, row);
    rows.push(row);
  }
  return rows;
}

/** "14 of the last 16 worked", or what can be said of fewer runs. */
export function runsSummary(rows: readonly AutomationRun[]): string {
  const finished = rows.filter((row) => row.outcome !== 'running');
  if (finished.length === 0) return 'No runs yet';
  const worked = finished.filter((row) => row.outcome === 'worked').length;
  if (finished.length === 1)
    return worked === 1 ? 'It worked' : "It didn't work";
  return `${worked} of the last ${finished.length} worked`;
}

/**
 * What a skipped run says. Station records that the occurrence was more than
 * the cutoff late, not why, so this does not claim Station was off.
 */
export function skippedReason(): string {
  const hours = AUTOMATION_RUN_POLICY.latenessCutoffMs / 3_600_000;
  return `it was more than ${hours} hours late.`;
}

/**
 * The row a `?run=` link names: by run id, log id or output id, for the
 * newest attempt of an occurrence or one it superseded (which lands on the
 * row that replaced it).
 */
export function findRunTarget(
  rows: readonly AutomationRun[],
  target: string | null,
): AutomationRun | undefined {
  if (!target) return undefined;
  const qualified = target.startsWith('schedule:')
    ? target.split(':').at(-1)
    : target;
  let logId = qualified;
  try {
    logId = qualified ? decodeURIComponent(qualified) : qualified;
  } catch {
    // An undecodable link names no run.
  }
  return rows.find((row) =>
    row.aliases.some((alias) => alias === target || alias === logId),
  );
}

/**
 * The second line of the notice for a pause Station made. A reason the runs
 * shared is quoted as recorded (the translator names a refusal it knows in
 * plain words). Without one, the runs' own recorded reasons decide what is
 * said: they differ, or Station has nothing more to say than what each run
 * recorded (an older pause, or runs that recorded no reason).
 */
export function pausedReasonLine(
  paused: NonNullable<SchedulerJob['pausedItself']>,
  rows: readonly AutomationRun[],
): string {
  if (paused.reason) {
    const known = describeProviderDefaultFailure(paused.reason);
    return `All ${paused.failures} ended the same way: ${
      known ? known.summary : `“${paused.reason}”`
    }`;
  }
  // Only the runs that led to the pause say how they ended: the newest
  // `failures` finished runs at or before it. A run started after the pause
  // (by hand, while it was off) is not one of them. When that set cannot be
  // established, or a run in it recorded no reason, nothing is claimed.
  const pausedAt = Date.parse(paused.at);
  const cohort = rows
    .filter(
      (row) =>
        row.outcome !== 'running' &&
        row.outcome !== 'skipped' &&
        (!Number.isFinite(pausedAt) || Date.parse(row.startedAt) <= pausedAt),
    )
    .slice(0, paused.failures);
  const established =
    cohort.length === paused.failures &&
    cohort.every(
      (row) =>
        (row.outcome === 'failed' || row.outcome === 'unknown') &&
        Boolean(row.reason?.trim()),
    );
  const differ =
    established && new Set(cohort.map((row) => row.reason?.trim())).size > 1;
  return differ
    ? 'They ended in different ways. Each run below says why.'
    : 'Each run below says what Station recorded.';
}

/** The two limits an automation has, in words, from the policy constants. */
export function automationLimits(job: SchedulerJob): string[] {
  const threshold = AUTOMATION_RUN_POLICY.fatigueFailureThreshold;
  const hours = AUTOMATION_RUN_POLICY.latenessCutoffMs / 3_600_000;
  return [
    `Pauses itself after ${threshold} runs in a row that didn't work.`,
    // Only a run in a chat or a Task is held to the cutoff.
    ...(job.target || job.projectId
      ? [`Skips a run that would start more than ${hours} hours late.`]
      : []),
  ];
}

/**
 * The next runs of an enabled automation, soonest first. A repeating rule's
 * runs follow its interval from the next one; a rule in cron form is
 * previewed by the server (`preview`), and an empty preview is no runs.
 */
export function nextRunTimes(
  job: SchedulerJob,
  preview: readonly string[] | undefined,
  now: number,
): number[] {
  if (!job.enabled) return [];
  const schedule = job.schedule;
  if (schedule?.kind === 'cron' || (!schedule && job.cron))
    return (preview ?? [])
      .map((iso) => Date.parse(iso))
      .filter((time) => Number.isFinite(time) && time >= now)
      .slice(0, NEXT_RUNS_SHOWN);
  const next = Date.parse(job.nextRun ?? '');
  if (!Number.isFinite(next)) return [];
  if (schedule?.kind === 'every')
    return Array.from(
      { length: NEXT_RUNS_SHOWN },
      (_, index) => next + index * schedule.everyMs,
    );
  return [next];
}

/**
 * The destination a run's row links to, and what to call it. A run in a chat
 * links to that chat; a run that started a Task links to the Task, which only
 * its recorded output names. A run that failed records its error as its
 * output, not the Task it may have started, so only a run that worked links.
 */
export function runDestination(
  row: AutomationRun,
  job: Pick<SchedulerJob, 'projectId'>,
):
  | { kind: 'chat'; conversationId: string; label: 'Open in chat' }
  | { kind: 'task'; label: 'Open task' }
  | null {
  if (row.outcome === 'skipped' || row.outcome === 'running') return null;
  if (job.projectId)
    return row.outcome === 'worked' && row.run.outputRef
      ? { kind: 'task', label: 'Open task' }
      : null;
  return row.conversationId
    ? {
        kind: 'chat',
        conversationId: row.conversationId,
        label: 'Open in chat',
      }
    : null;
}

/** The Task a project run started, named by the output that run recorded. */
export function taskIdFromRunOutput(content: string): string | null {
  try {
    const parsed: unknown = JSON.parse(content);
    const taskId =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as { taskId?: unknown }).taskId
        : undefined;
    return typeof taskId === 'string' && taskId ? taskId : null;
  } catch {
    return null;
  }
}

/** "2 min", or seconds for a run under a minute. */
export function durationText(secs: number | undefined): string {
  if (secs === undefined || !Number.isFinite(secs)) return '—';
  if (secs < 60) return `${Math.max(0, Math.round(secs))} sec`;
  return `${Math.round(secs / 60)} min`;
}
