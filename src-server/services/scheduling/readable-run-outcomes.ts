import type { RunSummary } from '@kontourai/station-contracts/runs';
import {
  SCHEDULER_RECENT_OUTCOMES_LIMIT,
  type SchedulerJob,
  type SchedulerRunOutcome,
} from '@kontourai/station-contracts/scheduler';
import { runOccurrenceId } from './scheduler-ledger.js';

function occurrenceOf(run: RunSummary): string {
  return runOccurrenceId({
    id: String(run.metadata?.legacyLogId ?? run.runId),
    attempt: run.attempt,
  });
}

function outcomeOf(run: RunSummary): SchedulerRunOutcome {
  if (run.metadata?.skipped) return 'skipped';
  if (run.metadata?.interrupted) return 'interrupted';
  if (run.metadata?.schedulerState === 'indeterminate') return 'unknown';
  return run.status === 'completed' ? 'worked' : 'failed';
}

/**
 * One automation's recent outcomes for a reader who may read some of its runs
 * but not all: the ledger's strip, counted the same way (a run that retried
 * is one, decided by its newest attempt; one still going is none), with each
 * run they may not read as `unknown`. `runs` are that automation's own,
 * oldest first. Undefined when they may read none of them.
 */
export function readableRunOutcomes(
  runs: readonly RunSummary[],
  mayRead: (run: RunSummary) => boolean,
): SchedulerJob['recentOutcomes'] {
  const seen = new Set(
    runs.filter((run) => run.status === 'running').map(occurrenceOf),
  );
  const newestFirst: SchedulerRunOutcome[] = [];
  let anyReadable = false;
  for (const run of [...runs].reverse()) {
    if (newestFirst.length > SCHEDULER_RECENT_OUTCOMES_LIMIT) break;
    const occurrence = occurrenceOf(run);
    if (seen.has(occurrence)) continue;
    seen.add(occurrence);
    const readable = mayRead(run);
    anyReadable ||= readable;
    newestFirst.push(readable ? outcomeOf(run) : 'unknown');
  }
  if (!anyReadable) return undefined;
  return {
    outcomes: newestFirst.slice(0, SCHEDULER_RECENT_OUTCOMES_LIMIT).reverse(),
    more: newestFirst.length > SCHEDULER_RECENT_OUTCOMES_LIMIT,
  };
}
