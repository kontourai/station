import type { RunSummary } from '@kontourai/station-contracts/runs';

export function parseQualifiedScheduleRun(runId: string | null) {
  if (!runId?.startsWith('schedule:')) return null;
  const [, providerId, jobName, logId, ...rest] = runId.split(':');
  if (!providerId || !jobName || !logId || rest.length) return null;
  try {
    return {
      providerId: decodeURIComponent(providerId),
      jobName: decodeURIComponent(jobName),
      logId: decodeURIComponent(logId),
    };
  } catch {
    return null;
  }
}

/** A qualified link can use a log alias only within the job it names. */
export function runLinkLogId(
  target: string,
  run: RunSummary,
): string | undefined {
  if (target.startsWith('schedule:')) {
    const parsed = parseQualifiedScheduleRun(target);
    return parsed &&
      parsed.jobName === run.sourceId &&
      parsed.providerId === run.providerId
      ? parsed.logId
      : undefined;
  }
  try {
    return decodeURIComponent(target);
  } catch {
    return undefined;
  }
}

/**
 * Whether a run is the one a link names: by its run id, the log id a
 * notification carries, or its output's id. One rule for the automation's
 * page, its run table, and the page a deleted automation's kept run opens on.
 */
export function runMatchesLink(run: RunSummary, target: string): boolean {
  const logId = runLinkLogId(target, run);
  return (
    run.runId === target ||
    (logId !== undefined &&
      (run.metadata?.legacyLogId === logId ||
        run.outputRef?.artifactId === logId))
  );
}

/**
 * A run's occurrence: its log id without the attempt suffix. A retried run's
 * attempts share one occurrence, and every surface that groups them (the run
 * table's deep link, the automation page's one-row-per-occurrence list) uses
 * this one rule.
 */
export function occurrenceOf(run: RunSummary): string {
  const logId =
    typeof run.metadata?.legacyLogId === 'string'
      ? run.metadata.legacyLogId
      : run.runId;
  const suffix = `-${run.attempt}`;
  return logId.endsWith(suffix) ? logId.slice(0, -suffix.length) : logId;
}

/** Less than this after its time is the scheduler's ordinary delay. */
const LATE_AFTER_MS = 5 * 60_000;

/**
 * When a run was due, if it started well after that: Station was off, or its
 * computer was asleep. Undefined for a run on time and one a person started.
 */
export function lateRunDue(run: RunSummary): string | undefined {
  const due = run.metadata?.scheduledFor;
  if (typeof due !== 'string' || run.metadata?.manual === true)
    return undefined;
  const late = Date.parse(run.startedAt) - Date.parse(due);
  return late >= LATE_AFTER_MS ? due : undefined;
}
