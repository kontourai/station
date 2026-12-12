import type { RunSummary } from '@kontourai/station-contracts/runs';

/**
 * The log id a `?run=` link names: the last `:` segment of a qualified run id
 * (`schedule:<provider>:<job>:<log>`), or the link itself, decoded. An
 * undecodable link names no log.
 */
export function runLinkLogId(target: string): string | undefined {
  const qualified = target.startsWith('schedule:')
    ? target.split(':').at(-1)
    : target;
  if (!qualified) return undefined;
  try {
    return decodeURIComponent(qualified);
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
  const logId = runLinkLogId(target);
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
