import type {
  SchedulerJob,
  SchedulerRunOutcome,
} from '@kontourai/station-contracts/scheduler';
import { ActionOverflowMenu } from '../../components/ActionOverflowMenu';
import { WarningGlyph } from '../../components/icons/Glyph';
import { StatusChip } from '../../components/StatusChip';
import { relTime } from '../../components/scheduler/JobDetail';
import { jobLabel } from '../../components/scheduler/jobName';
import { useJustCreated } from '../../components/scheduler/justCreated';
import {
  browserTimeZone,
  scheduleForJob,
} from '../../components/scheduler/scheduleValue';
import { Tag } from '../../components/Tag';
import type { AgentData } from '../../contexts/AgentsContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { scheduleSentence } from '../../lib/scheduleSentence';
import { isPlainLeftClick } from '../../utils/attentionOpen';
import { keepMeridiem } from '../../utils/runTime';
import { RunNowOutcome } from './AutomationActions';
import {
  automationAgentSlug,
  automationCreatedOn,
  automationFlag,
  automationStatus,
  hasFinished,
  lastOutcomeText,
  nextRunText,
  outcomesSummary,
} from './automationRow';
import type { AutomationWarning } from './automationWarnings';
import './automations-list.css';
import { useAutomationWarnings } from './useAutomationWarnings';
import { useRunNow } from './useRunNow';
import { useScrollIntoViewWhenSettled } from './useScrollIntoViewWhenSettled';

const OUTCOME_LABELS: Record<SchedulerRunOutcome, string> = {
  worked: 'Worked',
  failed: 'Failed',
  skipped: 'Skipped',
  'nothing-to-do': 'Nothing to do',
  unknown: 'Unknown',
};

/** Who runs it and where its results go, in the reader's words. */
function whoAndWhere(
  job: SchedulerJob,
  agents: readonly AgentData[],
  projectName: (id: string) => string | undefined,
): string {
  const slug = automationAgentSlug(job);
  const agent = slug ? agents.find((entry) => entry.slug === slug) : undefined;
  const where = job.projectId
    ? `a new task in ${projectName(job.projectId) ?? 'a project'}`
    : job.target?.kind === 'dedicated'
      ? 'its own chat'
      : job.target?.kind === 'conversation'
        ? 'a chat'
        : 'an output file';
  const line = [agent?.name ?? slug, agent?.engineDisplayName, where]
    .filter(Boolean)
    .join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** The strip's squares: shape as well as colour, one per run, oldest first. */
export function OutcomeCells({
  outcomes,
  label,
  className,
}: {
  outcomes: readonly SchedulerRunOutcome[];
  label: string;
  className?: string;
}) {
  return (
    <span
      className={['automations-strip', className].filter(Boolean).join(' ')}
      role="img"
      aria-label={label}
    >
      {outcomes.map((outcome, index) => (
        <span
          // Position is the identity: the strip is a fixed window.
          key={index}
          className={`automations-strip__cell automations-strip__cell--${outcome}`}
          title={OUTCOME_LABELS[outcome]}
        />
      ))}
    </span>
  );
}

function OutcomeStrip({ job }: { job: SchedulerJob }) {
  const outcomes = job.recentOutcomes?.outcomes ?? [];
  const summary = outcomesSummary(job);
  if (outcomes.length === 0)
    return <span className="automations-row__no-runs">{summary}</span>;
  return <OutcomeCells outcomes={outcomes} label={summary} />;
}

/** The legend for every strip on the page; rarer outcomes only when shown. */
export function OutcomeLegend({ jobs }: { jobs: readonly SchedulerJob[] }) {
  const shown = new Set(
    jobs.flatMap((job) => job.recentOutcomes?.outcomes ?? []),
  );
  const entries = (
    ['worked', 'failed', 'skipped', 'nothing-to-do', 'unknown'] as const
  ).filter(
    (outcome) =>
      (outcome !== 'unknown' && outcome !== 'nothing-to-do') ||
      shown.has(outcome),
  );
  return (
    <ul className="automations-legend" aria-label="Run outcomes">
      {entries.map((outcome) => (
        <li key={outcome} className="automations-legend__item">
          <span
            className={`automations-strip__cell automations-strip__cell--${outcome}`}
            aria-hidden="true"
          />
          {OUTCOME_LABELS[outcome]}
        </li>
      ))}
    </ul>
  );
}

/** The row's element id, so another part of the page can bring it into view. */
export function automationRowId(job: SchedulerJob): string {
  return `automation-row-${job.provider}-${job.name}`;
}

export interface AutomationRowActions {
  /** Run now answered: a run started. */
  onRunStarted: (job: SchedulerJob) => void;
  /** Run now failed to start one (the row says how; this is for the page). */
  onRunFailed: (job: SchedulerJob, error: Error) => void;
  onPause: (job: SchedulerJob, running: boolean) => void;
  onResume: (job: SchedulerJob) => void;
  onEdit: (job: SchedulerJob) => void;
  onDuplicate: (job: SchedulerJob) => void;
  onDelete: (job: SchedulerJob) => void;
}

/** A pause, resume or delete whose request is in flight. */
export type PendingRowAction = Readonly<{
  name: string;
  action: 'pause' | 'resume' | 'delete';
}>;

const PENDING_WORDS: Record<PendingRowAction['action'], string> = {
  pause: 'Pausing…',
  resume: 'Resuming…',
  delete: 'Deleting…',
};

export function ScheduleAutomationList({
  jobs,
  agents,
  projectName,
  onOpen,
  isRunning,
  getMissedCount,
  pendingAction,
  actions,
  now = Date.now(),
}: {
  jobs: readonly SchedulerJob[];
  agents: readonly AgentData[];
  projectName: (id: string) => string | undefined;
  /** Opens the automation's own page. */
  onOpen: (job: SchedulerJob) => void;
  isRunning: (name: string) => boolean;
  getMissedCount: (name: string) => number;
  pendingAction?: PendingRowAction;
  actions: AutomationRowActions;
  now?: number;
}) {
  const readerZone = browserTimeZone();
  const warningsFor = useAutomationWarnings();
  const justCreated = useJustCreated();
  const isCreated = (job: SchedulerJob) =>
    justCreated?.provider === job.provider && justCreated.name === job.name;
  const createdRow = jobs.find(isCreated);
  // The new row comes into view, wherever the list had been scrolled to, once
  // the dialog that made it has closed and given focus back.
  useScrollIntoViewWhenSettled(
    createdRow ? automationRowId(createdRow) : undefined,
  );
  return (
    <ul className="automations-list" aria-label="All automations">
      {jobs.map((job) => (
        <AutomationRow
          key={`${job.provider}:${job.name}`}
          job={job}
          jobs={jobs}
          agents={agents}
          warnings={hasFinished(job, now) ? [] : warningsFor(job, agents)}
          projectName={projectName}
          onOpen={onOpen}
          running={isRunning(job.name)}
          created={isCreated(job)}
          missed={getMissedCount(job.name)}
          pending={
            pendingAction?.name === job.name ? pendingAction.action : undefined
          }
          actions={actions}
          now={now}
          readerZone={readerZone}
        />
      ))}
    </ul>
  );
}

/**
 * One automation's row. Run now is the page's own keyed operation (`useRunNow`),
 * held here because the ⋯ menu unmounts when it closes and the outcome of a
 * press must outlive it: the status slot carries the chip, and Run now stays
 * off while that outcome is unsettled.
 */
function AutomationRow({
  job,
  jobs,
  agents,
  warnings,
  projectName,
  onOpen,
  running,
  created,
  missed,
  pending,
  actions,
  now,
  readerZone,
}: {
  job: SchedulerJob;
  jobs: readonly SchedulerJob[];
  agents: readonly AgentData[];
  /** What would stop its next run working; its page has the fixes. */
  warnings: readonly AutomationWarning[];
  projectName: (id: string) => string | undefined;
  onOpen: (job: SchedulerJob) => void;
  running: boolean;
  /** This row is the one the person just created. */
  created: boolean;
  missed: number;
  pending: PendingRowAction['action'] | undefined;
  actions: AutomationRowActions;
  now: number;
  readerZone: ReturnType<typeof browserTimeZone>;
}) {
  const { navigate } = useNavigation();
  const runNow = useRunNow(job, {
    onStarted: () => actions.onRunStarted(job),
    onError: (error) => actions.onRunFailed(job, error),
  });
  const label = jobLabel(job);
  const status = automationStatus(job, running, now);
  const finished = hasFinished(job, now);
  const flag = automationFlag(job);
  // A flagged row ("Last run didn't work") already says its last run: one
  // statement of one fact, not the flag, the red cell and "Last run failed".
  const lastOutcome = flag ? null : lastOutcomeText(job);
  // Automations that share a name are told apart by when they were made.
  const createdOn = automationCreatedOn(job, jobs, jobLabel, now);
  const runOutcome = Boolean(runNow.ranFailed) || runNow.state.kind !== 'idle';
  // The new row says so in its status track, before its state, and keeps saying
  // so until the person leaves the page.
  const createdChip = created ? (
    <StatusChip tone="positive" role="status">
      Created
    </StatusChip>
  ) : null;
  return (
    <li
      className={`automations-row${runOutcome ? ' automations-row--outcome' : ''}`}
      id={automationRowId(job)}
      data-testid={`job-row-${job.name}`}
      aria-busy={pending ? true : undefined}
    >
      <div className="automations-row__main">
        <a
          className="automations-row__name"
          href={`/automations/${encodeURIComponent(job.name)}`}
          onClick={(event) => {
            if (!isPlainLeftClick(event)) return;
            event.preventDefault();
            onOpen(job);
          }}
        >
          {label}
        </a>
        <p className="automations-row__who">
          <span>{whoAndWhere(job, agents, projectName)}</span>
          {createdOn && <Tag>{createdOn}</Tag>}
          {flag && (
            <span className="automations-row__flag">
              <WarningGlyph /> {flag}
            </span>
          )}
          {warnings.length > 0 && (
            <span className="automations-row__flag">
              <WarningGlyph />{' '}
              {warnings.length === 1
                ? warnings[0]!.words
                : `${warnings.length} things to fix before it runs`}
            </span>
          )}
          {missed > 0 && (
            <span className="automations-row__flag">
              <WarningGlyph /> Missed {missed} while running
            </span>
          )}
        </p>
      </div>
      <div className="automations-row__when">
        <span>
          {keepMeridiem(scheduleSentence(scheduleForJob(job), readerZone))}
        </span>
        <span className="automations-row__muted">
          {keepMeridiem(nextRunText(job, now))}
        </span>
      </div>
      <div className="automations-row__runs">
        <OutcomeStrip job={job} />
        {job.lastRun && (
          <span className="automations-row__muted automations-row__last-run">
            Last run: {relTime(job.lastRun)}
          </span>
        )}
        {lastOutcome && (
          <span className="automations-row__muted automations-row__last-outcome">
            {lastOutcome}
          </span>
        )}
      </div>
      {runOutcome ? (
        <span className="automations-row__status">
          {createdChip}
          <RunNowOutcome
            runNow={runNow}
            onSeeRun={(runId) =>
              navigate(
                `/automations/${encodeURIComponent(job.name)}?run=${encodeURIComponent(runId)}`,
              )
            }
          />
        </span>
      ) : (
        <span
          className={`automations-row__status automations-row__status--${status.toLowerCase()}`}
        >
          {createdChip}
          <span className="automations-row__status-dot" aria-hidden="true" />
          {pending ? PENDING_WORDS[pending] : status}
        </span>
      )}
      <div className="automations-row__menu">
        <ActionOverflowMenu
          label={`Actions for ${label}`}
          actions={[
            {
              key: 'run',
              label: 'Run now',
              disabled: running || runNow.pending || pending === 'delete',
              onSelect: runNow.start,
            },
            // A finished one-time automation has nothing to pause or
            // resume: turning it on would not run it again.
            ...(finished
              ? []
              : [
                  job.enabled
                    ? {
                        key: 'pause',
                        label: 'Pause',
                        disabled: Boolean(pending),
                        onSelect: () => actions.onPause(job, running),
                      }
                    : {
                        key: 'resume',
                        label: 'Resume',
                        disabled: Boolean(pending),
                        onSelect: () => actions.onResume(job),
                      },
                ]),
            {
              key: 'edit',
              label: 'Edit',
              haspopup: 'dialog' as const,
              onSelect: () => actions.onEdit(job),
            },
            {
              key: 'duplicate',
              label: 'Duplicate',
              haspopup: 'dialog' as const,
              onSelect: () => actions.onDuplicate(job),
            },
            {
              key: 'delete',
              label: 'Delete',
              tone: 'danger' as const,
              haspopup: 'dialog' as const,
              disabled: Boolean(pending),
              onSelect: () => actions.onDelete(job),
            },
          ]}
        />
      </div>
    </li>
  );
}
