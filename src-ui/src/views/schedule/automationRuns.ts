import type { RunSummary } from '@kontourai/station-contracts/runs';
import {
  AUTOMATION_RUN_POLICY,
  type SchedulerJob,
  type SchedulerRunOutcome,
} from '@kontourai/station-contracts/scheduler';
import { occurrenceOf, runLinkLogId } from '../../components/scheduler/runLink';
import { describeProviderDefaultFailure } from '../../utils/providerDefaultFailure';

/** Runs the page's strip and log show. */
const AUTOMATION_PAGE_RUNS = 16;

/** The next runs the page lists. */

/** What a run on the page is, in the strip's four shapes plus one in flight. */
type PageRunOutcome = SchedulerRunOutcome | 'running' | 'waiting';

/** Whether the run has not ended: it takes no place among finished ones. */
export function isUnfinished(
  outcome: PageRunOutcome,
): outcome is 'running' | 'waiting' {
  return outcome === 'running' || outcome === 'waiting';
}

export interface AutomationRun {
  /** The run's own id, the key rows and `?run=` links use. */
  id: string;
  outcome: PageRunOutcome;
  startedAt: string;
  manual: boolean;
  durationSecs?: number;
  /** The recorded reason, for a run that did not work, was held or waits. */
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

function outcomeOf(run: RunSummary): PageRunOutcome {
  if (run.metadata?.skipped === 'late' || run.metadata?.skipped === 'held')
    return 'skipped';
  if (run.metadata?.skipped === 'nothing-to-do') return 'nothing-to-do';
  if (run.status === 'completed') return 'worked';
  if (run.metadata?.schedulerState === 'indeterminate') return 'unknown';
  if (run.status === 'failed' || run.status === 'cancelled') return 'failed';
  return run.metadata?.waitingFor ? 'waiting' : 'running';
}

/** Why the run did not work, was skipped or has not started. */
function reasonOf(
  run: RunSummary,
  outcome: PageRunOutcome,
): string | undefined {
  if (outcome === 'waiting') return String(run.metadata?.waitingFor);
  if (outcome === 'skipped' && run.metadata?.skipped === 'late')
    return skippedReason();
  return outcome === 'failed' || outcome === 'unknown' || outcome === 'skipped'
    ? run.failureMessage
    : undefined;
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
  // Group the attempts of each occurrence first. The scheduler gives every
  // attempt of one occurrence the same start time, so the newest attempt is
  // the highest attempt number (the later start only breaks a tie), and every
  // attempt's ids are collected before the window is applied.
  const attempts = new Map<string, RunSummary[]>();
  for (const run of runs) {
    if (
      run.source !== 'schedule' ||
      run.sourceId !== job.name ||
      run.providerId !== job.provider
    )
      continue;
    const occurrence = occurrenceOf(run);
    const group = attempts.get(occurrence);
    if (group) group.push(run);
    else attempts.set(occurrence, [run]);
  }
  const newest = (group: RunSummary[]) =>
    group.reduce((best, run) =>
      run.attempt > best.attempt ||
      (run.attempt === best.attempt &&
        Date.parse(run.startedAt) > Date.parse(best.startedAt))
        ? run
        : best,
    );
  const ordered = [...attempts.values()]
    .map((group) => ({ group, run: newest(group) }))
    .sort(
      (left, right) =>
        Date.parse(right.run.startedAt) - Date.parse(left.run.startedAt),
    );
  const rows: AutomationRun[] = [];
  let finished = 0;
  for (const { group, run } of ordered) {
    const outcome = outcomeOf(run);
    // The window is finished runs; an active receipt is listed however far
    // back it sorts, and takes no place in the window.
    if (!isUnfinished(outcome)) {
      if (finished >= limit) continue;
      finished += 1;
    }
    const durationSecs = run.metadata?.durationSecs;
    const reason = reasonOf(run, outcome);
    rows.push({
      id: run.runId,
      outcome,
      startedAt: run.startedAt,
      manual: run.metadata?.manual === true,
      ...(typeof durationSecs === 'number' ? { durationSecs } : {}),
      ...(reason ? { reason } : {}),
      ...(runConversationId(run)
        ? { conversationId: runConversationId(run) }
        : {}),
      run,
      aliases: [...new Set(group.flatMap(idsOf))],
    });
  }
  return rows;
}

/**
 * "14 of the last 16 worked", or what can be said of fewer runs. A run whose
 * check found nothing to do started no agent, so it is counted apart.
 */
export function runsSummary(rows: readonly AutomationRun[]): string {
  const settled = rows.filter((row) => !isUnfinished(row.outcome));
  const finished = settled.filter((row) => row.outcome !== 'nothing-to-do');
  const quiet = settled.length - finished.length;
  if (quiet > 0) {
    const nothing = `${quiet} had nothing to do`;
    return finished.length === 0
      ? nothing
      : `${finished.filter((row) => row.outcome === 'worked').length} of ${finished.length} worked, ${nothing}`;
  }
  if (finished.length === 0)
    return rows.length > 0 ? 'No finished runs yet' : 'No runs yet';
  const worked = finished.filter((row) => row.outcome === 'worked').length;
  if (finished.length === 1 && finished[0]!.outcome === 'skipped')
    return 'It was skipped';
  if (finished.length === 1)
    return worked === 1 ? 'It worked' : "It didn't work";
  return `${worked} of the last ${finished.length} worked`;
}

/**
 * What a late run says. Station records that the occurrence was more than
 * the cutoff late, not why, so this does not claim Station was off.
 */
function skippedReason(): string {
  const hours = AUTOMATION_RUN_POLICY.latenessCutoffMs / 3_600_000;
  return `It was more than ${hours} hours late.`;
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
  const logId = runLinkLogId(target);
  return rows.find((row) =>
    row.aliases.some((alias) => alias === target || alias === logId),
  );
}

/**
 * The second line of the notice for a pause Station made. A reason the runs
 * shared is quoted as recorded (the translator names a refusal it knows in
 * plain words). Otherwise Station says what the scheduler recorded when it
 * paused: that the reasons differed, or nothing more than what each run
 * recorded (an older pause, or runs that recorded no reason).
 */
export function pausedReasonLine(
  paused: NonNullable<SchedulerJob['pausedItself']>,
): string {
  const known = describeProviderDefaultFailure(
    paused.reason ?? '',
    paused.reasonCode,
  );
  if (known) return `All ${paused.failures} ended the same way. ${known.body}`;
  if (paused.reason)
    return `All ${paused.failures} ended the same way: “${paused.reason}”`;
  return paused.reasonsDiffered === true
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
  if (
    row.outcome === 'skipped' ||
    row.outcome === 'nothing-to-do' ||
    isUnfinished(row.outcome)
  )
    return null;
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
