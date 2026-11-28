import type { RunSummary } from '@kontourai/station-contracts/runs';
import {
  AUTOMATION_RUN_POLICY,
  type SchedulerJob,
  type SchedulerRunOutcome,
} from '@kontourai/station-contracts/scheduler';

/** Runs the page's strip and log show. */
export const AUTOMATION_PAGE_RUNS = 16;

/** The next runs the page lists. */
const NEXT_RUNS_SHOWN = 5;

/** What a run on the page is, in the strip's four shapes plus one in flight. */
export type PageRunOutcome = SchedulerRunOutcome | 'running';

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
 * retried is one, decided by its newest attempt).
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
  const seen = new Set<string>();
  const rows: AutomationRun[] = [];
  for (const run of own) {
    const occurrence = occurrenceOf(run);
    if (seen.has(occurrence)) continue;
    seen.add(occurrence);
    const outcome = outcomeOf(run);
    const durationSecs = run.metadata?.durationSecs;
    rows.push({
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
    });
    if (rows.length === limit) break;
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

/** The plain words for a run that was skipped, from the lateness cutoff. */
export function skippedReason(): string {
  const hours = AUTOMATION_RUN_POLICY.latenessCutoffMs / 3_600_000;
  return `Station was off; the run was more than ${hours} hours late`;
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
