import type { RunSummary } from '@kontourai/station-contracts/runs';
import {
  AUTOMATION_RUN_POLICY,
  type SchedulerJob,
  type SchedulerRunOutcome,
} from '@kontourai/station-contracts/scheduler';
import {
  lateRunDue,
  occurrenceOf,
  runLinkLogId,
} from '../../components/scheduler/runLink';
import { describeProviderDefaultFailure } from '../../utils/providerDefaultFailure';

/** What a run on the page is, in the strip's shapes plus one in flight. */
type PageRunOutcome = SchedulerRunOutcome | 'running';

export interface AutomationRun {
  /** The run's own id, the key rows and `?run=` links use. */
  id: string;
  outcome: PageRunOutcome;
  startedAt: string;
  /** When it should have run, for one that started late (`lateRunDue`). */
  dueAt?: string;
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

function outcomeOf(run: RunSummary): PageRunOutcome {
  if (run.metadata?.skipped) return 'skipped';
  if (run.status === 'completed') return 'worked';
  if (run.metadata?.interrupted) return 'interrupted';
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
  limit = Number.POSITIVE_INFINITY,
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
    if (outcome !== 'running') {
      if (finished >= limit) continue;
      finished += 1;
    }
    const durationSecs = run.metadata?.durationSecs;
    rows.push({
      id: run.runId,
      outcome,
      startedAt: run.startedAt,
      ...(lateRunDue(run) ? { dueAt: lateRunDue(run) } : {}),
      manual: run.metadata?.manual === true,
      ...(typeof durationSecs === 'number' ? { durationSecs } : {}),
      ...(outcome === 'failed' ||
      outcome === 'interrupted' ||
      outcome === 'unknown'
        ? run.failureMessage
          ? { reason: run.failureMessage }
          : {}
        : {}),
      ...(runConversationId(run)
        ? { conversationId: runConversationId(run) }
        : {}),
      run,
      aliases: [...new Set(group.flatMap(idsOf))],
    });
  }
  return rows;
}

/** A run whose chat asks something. */
export const WAITING_FOR_YOU = 'Waiting for you';
/** The way to that question, by one name wherever it is offered. */
export const ANSWER_IN_CHAT = 'Answer in chat';

/** Whether a run is held up by a question in its chat. */
export function isWaiting(
  row: AutomationRun,
  waitingChats: ReadonlySet<string>,
): boolean {
  return (
    row.outcome === 'running' &&
    row.conversationId !== undefined &&
    waitingChats.has(row.conversationId)
  );
}

/**
 * The chat of an automation's run that is going now, as the list of runs has
 * it: `undefined` while none is going, `null` while it is in no chat (yet).
 */
export function chatOfRunUnderWay(
  job: SchedulerJob,
  runs: readonly RunSummary[],
): string | null | undefined {
  const jobId = job.unattendedPrincipal?.jobId;
  const run = runs.find(
    (candidate) =>
      candidate.source === 'schedule' &&
      candidate.status === 'running' &&
      candidate.providerId === job.provider &&
      candidate.sourceId === job.name &&
      (!jobId ||
        !candidate.metadata?.jobId ||
        candidate.metadata.jobId === jobId),
  );
  return run && (job.target?.conversationId ?? null);
}

/** "14 of the last 16 worked", or what can be said of fewer runs. */
export function runsSummary(finished: readonly AutomationRun[]): string {
  if (finished.length === 0) return 'No runs yet';
  const worked = finished.filter((row) => row.outcome === 'worked').length;
  if (finished.length === 1) {
    if (finished[0]!.outcome === 'interrupted') return 'It was interrupted';
    if (finished[0]!.outcome === 'unknown')
      return "Station doesn't know whether it worked";
    return worked === 1 ? 'It worked' : "It didn't work";
  }
  return `${worked} of the last ${finished.length} worked`;
}

/**
 * What a skipped run says. Of a late one Station records that it was more
 * than the cutoff late, not why, so this does not claim Station was off.
 */
export function skippedReason(run: RunSummary): string {
  if (run.metadata?.skipped === 'chat-waiting')
    return 'Its chat was waiting for an answer.';
  if (run.metadata?.skipped === 'chat-busy') return 'Its chat was still busy.';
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
  return rows.find((row) => {
    const logId = runLinkLogId(target, row.run);
    return row.aliases.some((alias) => alias === target || alias === logId);
  });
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
 * links to that chat, also while it runs, for it may be waiting there. A run
 * that started a Task links to the Task, which only its recorded output names.
 * Any other run links to its output. A run that failed records its error as its
 * output, and the row already says that, so only a run that worked links to
 * either.
 */
export function runDestination(
  row: AutomationRun,
  job: Pick<SchedulerJob, 'projectId'>,
):
  | {
      kind: 'chat';
      conversationId: string;
      label: 'Open in chat' | 'Open chat';
    }
  | { kind: 'task'; label: 'Open task' }
  | { kind: 'output'; label: 'Output' }
  | null {
  if (row.outcome === 'skipped') {
    // Only the run's own read-authorized target identifies this chat. A
    // schedule may have moved since then, or skipped before reaching a chat.
    const reason = row.run.metadata?.skipped;
    if (
      !job.projectId &&
      row.conversationId &&
      (reason === 'chat-busy' || reason === 'chat-waiting')
    )
      return {
        kind: 'chat',
        conversationId: row.conversationId,
        label: 'Open chat',
      };
    return null;
  }
  if (row.conversationId && !job.projectId)
    return {
      kind: 'chat',
      conversationId: row.conversationId,
      label: 'Open in chat',
    };
  // Its Task is where an interrupted run can be continued.
  if (row.outcome === 'interrupted')
    return row.run.outputRef && job.projectId
      ? { kind: 'task', label: 'Open task' }
      : null;
  if (!row.run.outputRef || row.outcome === 'running' || row.reason)
    return null;
  if (!job.projectId) return { kind: 'output', label: 'Output' };
  return row.outcome === 'worked' ? { kind: 'task', label: 'Open task' } : null;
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
