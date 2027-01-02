import type {
  SchedulerJob,
  SchedulerRunOutcome,
} from '@kontourai/station-contracts/scheduler';
import { jobLabel } from '../../components/scheduler/jobName';
import {
  browserTimeZone,
  scheduleForJob,
} from '../../components/scheduler/scheduleValue';
import { inAnotherZone, runInstant } from '../../utils/runTime';

/** What moving a file automation into its own chat changes, and what not. */
export function ownChatMessage(job: SchedulerJob): string {
  return `${
    job.enabled ? 'From the next run' : 'Once you resume it'
  }, results and questions come into that chat. Its schedule, past runs and files stay.`;
}

export function pauseMessage(label: string): string {
  return `Pause future runs of “${label}”? The current run will continue.`;
}

/** "Mon 8:00 AM", with the date when it is more than six days away. */
function runLabel(at: number, now: number): string {
  return runInstant(at, { weekday: true, date: at - now > 6 * 86_400_000 });
}

/**
 * A one-time automation whose time has passed and that has a run row at or
 * after that time (a run, or the record that it was missed because Station
 * was off): it will not run again, whatever its stored on or off says
 * (a one-time automation set to be removed after its run is turned off once
 * that run succeeds). Derived from the list read; nothing stores it. A run
 * started by hand before its time does not finish it.
 */
export function hasFinished(job: SchedulerJob, now: number): boolean {
  const schedule = job.schedule;
  if (schedule?.kind !== 'at' || schedule.timeMs > now) return false;
  const lastRun = Date.parse(job.lastRun ?? '');
  return Number.isFinite(lastRun) && lastRun >= schedule.timeMs;
}

/**
 * A finished one-time automation whose newest outcome is a skipped occurrence:
 * Station was off when it was due and recorded it missed instead of running
 * it late. Its last run row is that record, so "Ran" would be untrue.
 */
function wasMissed(job: SchedulerJob): boolean {
  return job.recentOutcomes?.outcomes.at(-1) === 'skipped';
}

/** A finished one-time automation whose run Station's restart cut off. */
function wasInterrupted(job: SchedulerJob): boolean {
  return job.recentOutcomes?.outcomes.at(-1) === 'interrupted';
}

function shortDate(ms: number): string {
  return runInstant(ms, { date: true });
}

export const projectHoldText = {
  unavailable: 'Project unavailable',
  'paused-or-archived': 'Project paused or archived',
  'preview-off': 'Project schedules preview is off',
} satisfies Record<NonNullable<SchedulerJob['projectHold']>, string>;

/** Whether the row's rule is written in a zone that is not the reader's. */
export function ruleInAnotherZone(
  job: SchedulerJob,
  readerZone = browserTimeZone(),
): boolean {
  return inAnotherZone(scheduleForJob(job), readerZone);
}

// An unanswered Tailscale creator shares the hold with jobs that have no
// creator at all. Once answered, the hold changes or clears.
export function unansweredJobLogin(job: SchedulerJob) {
  const prefix = 'human:tailscale-serve:';
  const id = job.createdBy?.userId;
  if (job.wontRun !== 'no-creator' || !id?.startsWith(prefix)) return;
  const login = id.slice(prefix.length).toLowerCase();
  if (login)
    return {
      login,
      message: `It was made under ${login}. Answer whose sign-in that is on Station’s computer first.`,
      linkedMessage: `It was made under ${login}. Answer whose sign-in that is first.`,
    };
}

/**
 * What the row says about the next run, on the reader's clock. Beside a rule
 * written in another zone it says so: "Next: Fri 1:00 AM your time".
 */
export function nextRunText(
  job: SchedulerJob,
  now: number,
  readerZone = browserTimeZone(),
): string {
  if (hasFinished(job, now)) {
    if (wasMissed(job) && job.schedule?.kind === 'at')
      return `Missed ${shortDate(job.schedule.timeMs)}`;
    // Without outcomes the read cannot say whether its last row was a run.
    if (!job.recentOutcomes) return 'No more runs';
    return `Ran ${shortDate(Date.parse(job.lastRun ?? ''))}`;
  }
  if (job.wontRun && job.enabled)
    return (
      unansweredJobLogin(job)?.message ??
      (job.wontRun === 'no-creator'
        ? 'Nobody is recorded for it'
        : 'Somebody else set this up')
    );
  if (job.projectHold) return projectHoldText[job.projectHold];
  if (!job.enabled) return "Won't run while paused";
  const next = Date.parse(job.nextRun ?? '');
  if (Number.isFinite(next)) {
    const whose = ruleInAnotherZone(job, readerZone) ? ' your time' : '';
    return `Next: ${runLabel(next, now)}${whose}`;
  }
  if (job.schedule?.kind === 'at' && job.schedule.timeMs <= now)
    return 'No more runs';
  return 'Next run unknown';
}

/** As the Inbox calls it, so that both say the same about one automation. */
export const NEEDS_A_DECISION = 'Needs a decision';

export type AutomationStatus =
  | 'Active'
  | 'Held'
  | "Won't run"
  | typeof NEEDS_A_DECISION
  | 'Paused'
  | 'Running'
  | 'Done'
  | 'Interrupted'
  | 'Missed';

export function automationStatus(
  job: SchedulerJob,
  running: boolean,
  now: number,
): AutomationStatus {
  if (running) return 'Running';
  if (hasFinished(job, now)) {
    if (wasMissed(job)) return 'Missed';
    return wasInterrupted(job) ? 'Interrupted' : 'Done';
  }
  if (job.enabled && job.wontRun) return "Won't run";
  if (job.enabled && job.projectHold) return 'Held';
  if (job.enabled && job.stoppedAtTool) return NEEDS_A_DECISION;
  return job.enabled ? 'Active' : 'Paused';
}

/** The status in a class name. */
export function statusClass(status: AutomationStatus): string {
  return status.toLowerCase().replace(/[^a-z]+/g, '-');
}

/**
 * Where a row sorts: what needs the person first, then active, then paused,
 * then done, interrupted or missed. `waiting`: its run is held up by a question.
 */
export function statusRank(
  job: SchedulerJob,
  now: number,
  waiting = false,
): number {
  if (waiting) return -1;
  if (hasFinished(job, now)) return 2;
  if (automationStatus(job, false, now) === NEEDS_A_DECISION) return -1;
  return job.enabled && !job.projectHold && !job.wontRun ? 0 : 1;
}

/**
 * The row's warning, if any: Station pausing the automation itself outranks
 * a run of them, because it is why the status reads Paused. The scheduler
 * counts a run whose outcome is unknown as not having worked, so the words
 * say "didn't work", which is true of a failed run and of an unknown one;
 * "failed" would claim more than Station knows about the unknown ones.
 */
export function automationFlag(job: SchedulerJob): string | null {
  if (job.pausedItself)
    return `Paused itself after ${job.pausedItself.failures} runs that didn't work`;
  const failures = job.consecutiveFailures ?? 0;
  if (failures === 1) return "Last run didn't work";
  if (failures > 1) return `Last ${failures} runs didn't work`;
  return null;
}

const OUTCOME_WORDS: Record<SchedulerRunOutcome, string> = {
  worked: 'worked',
  failed: 'failed',
  skipped: 'skipped',
  interrupted: 'interrupted',
  unknown: 'outcome unknown',
};

/**
 * The strip's accessible name: what the squares show, counted. "Last 12
 * runs: 10 worked, 2 failed." Absent outcomes are said to be unknown.
 */
export function outcomesSummary(job: SchedulerJob): string {
  const recent = job.recentOutcomes;
  if (!recent) return 'Recent runs unknown';
  const { outcomes, more } = recent;
  if (outcomes.length === 0) return 'No runs yet';
  const counts = new Map<SchedulerRunOutcome, number>();
  for (const outcome of outcomes)
    counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  const parts = (
    ['worked', 'failed', 'interrupted', 'skipped', 'unknown'] as const
  )
    .filter((outcome) => counts.has(outcome))
    .map((outcome) => `${counts.get(outcome)} ${OUTCOME_WORDS[outcome]}`);
  const runs = outcomes.length === 1 ? 'run' : `${outcomes.length} runs`;
  return `${more ? 'Last' : 'All'} ${runs}: ${parts.join(', ')}`.replace(
    /^All run:/,
    'One run:',
  );
}

/** How the newest run ended, in words, for the phone row. */
export function lastOutcomeText(job: SchedulerJob): string | null {
  const last = job.recentOutcomes?.outcomes.at(-1);
  if (!last) return null;
  return last === 'unknown'
    ? 'Last run outcome unknown'
    : `Last run ${OUTCOME_WORDS[last]}`;
}

/** Monitor Tasks use their own Agent, even on jobs with a legacy agent field. */
export function automationAgentSlug(job: SchedulerJob): string | undefined {
  return (
    job.monitor?.agentId ??
    (job.target?.kind === 'dedicated' ? job.target.agent : job.agent)
  );
}

/** The Agent a file run uses; one saved with none, or before Agents had public names, runs Station's own. */
export function scheduledAgentSlug(job: SchedulerJob): string {
  return !job.agent || job.agent === 'default' ? 'station' : job.agent;
}

/** The destination on the list and on the automation itself. */
export function automationDestination(
  job: SchedulerJob,
  projectName?: (id: string) => string | undefined,
): string {
  if (job.monitor) {
    const project = projectName?.(job.monitor.projectId);
    return project ? `A review Task in ${project}` : 'A review Task';
  }
  if (job.projectId)
    return `A new task in ${projectName?.(job.projectId) ?? 'a project'}`;
  if (job.target?.kind === 'dedicated') return 'Its own chat';
  return job.target ? 'A chat' : 'An output file';
}

/** The new-automation form's start when a person duplicates this one. */
export function duplicateAutomationPrefill(job: SchedulerJob) {
  return {
    name: `${job.displayName ?? job.name} copy`,
    cron: job.cron,
    schedule: job.schedule,
    prompt: job.prompt,
    agent: job.agent,
  };
}

function groupByLabel<T>(items: Iterable<T>, label: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = label(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/** How much of the creation moment a label carries. */
type CreatedPrecision = 'day' | 'time' | 'seconds';
const CREATED_PRECISIONS: readonly CreatedPrecision[] = [
  'day',
  'time',
  'seconds',
];

/**
 * "Created Dec 5": what tells apart automations that share a name. A name
 * nothing else shares carries none. The label is as short as can tell the row
 * from the others of its name: the day; then, when another was made the same
 * day, the time; then, when another reads the same minute, the second; and
 * when even that collides, an ordinal (#1, #2) by creation order. One from an
 * earlier year adds the year. Never relative, so a row reads the same
 * tomorrow. Absent when the Station recorded no usable creation time.
 */
export function automationCreationLabels(
  jobs: readonly SchedulerJob[],
  now = Date.now(),
): ReadonlyMap<SchedulerJob, string> {
  const labels = new Map<SchedulerJob, string>();
  const groups = groupByLabel(jobs, (job) =>
    jobLabel(job).trim().toLowerCase(),
  );
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const pending = new Map<SchedulerJob, number>();
    for (const job of group) {
      const at = Date.parse(
        typeof job.createdAt === 'string' ? job.createdAt : '',
      );
      if (Number.isFinite(at)) pending.set(job, at);
    }

    // Only rows that still read alike need the next precision.
    for (const precision of CREATED_PRECISIONS) {
      if (!pending.size) break;
      const matches = groupByLabel(pending, ([, at]) =>
        createdText(at, precision, now),
      );
      for (const [text, rows] of matches) {
        if (rows.length === 1) {
          const [job] = rows[0];
          labels.set(job, text);
          pending.delete(job);
        } else if (precision === 'seconds') {
          rows.sort(
            ([left, leftAt], [right, rightAt]) =>
              leftAt - rightAt || left.name.localeCompare(right.name),
          );
          rows.forEach(([job], index) =>
            labels.set(job, `${text} #${index + 1}`),
          );
        }
      }
    }
  }
  return labels;
}

/**
 * The same fact for one automation on its own page: "Created Dec 5", in the
 * form a repeated name carries in the list, never relative.
 */
export function automationCreatedLabel(
  job: SchedulerJob,
  now = Date.now(),
): string | undefined {
  const created = Date.parse(
    typeof job.createdAt === 'string' ? job.createdAt : '',
  );
  return Number.isFinite(created)
    ? createdText(created, 'day', now)
    : undefined;
}

function createdText(
  created: number,
  precision: CreatedPrecision,
  now: number,
): string {
  const date = new Date(created);
  const parts = [
    date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      ...(date.getFullYear() === new Date(now).getFullYear()
        ? {}
        : { year: 'numeric' as const }),
    }),
    ...(precision === 'day'
      ? []
      : [
          date.toLocaleTimeString(undefined, {
            timeStyle: precision === 'seconds' ? 'medium' : 'short',
          }),
        ]),
  ];
  return `Created ${parts.join(', ')}`;
}
