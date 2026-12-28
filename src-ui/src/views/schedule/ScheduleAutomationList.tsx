import type {
  SchedulerJob,
  SchedulerRunOutcome,
} from '@kontourai/station-contracts/scheduler';
import { useRef } from 'react';
import {
  ActionOverflowMenu,
  type OverflowMenuHandle,
} from '../../components/ActionOverflowMenu';
import { WarningGlyph } from '../../components/icons/Glyph';
import { StatusChip } from '../../components/StatusChip';
import { relTime } from '../../components/scheduler/JobDetail';
import { jobLabel } from '../../components/scheduler/jobName';
import { useJustCreated } from '../../components/scheduler/justCreated';
import {
  browserTimeZone,
  scheduleForJob,
} from '../../components/scheduler/scheduleValue';
import { LiveStatusGlyph } from '../../components/status/LiveStatusGlyph';
import { Tag } from '../../components/Tag';
import type { AgentData } from '../../contexts/AgentsContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useContextMenuGesture } from '../../hooks/useContextMenuGesture';
import { scheduleSentence } from '../../lib/scheduleSentence';
import { isPlainLeftClick } from '../../utils/attentionOpen';
import { keepMeridiem } from '../../utils/runTime';
import { RunNowOutcome } from './AutomationActions';
import {
  automationAgentSlug,
  automationCreatedOn,
  automationDestination,
  automationFlag,
  automationStatus,
  hasFinished,
  lastOutcomeText,
  NEEDS_A_DECISION,
  nextRunText,
  outcomesSummary,
  statusClass,
} from './automationRow';
import { WAITING_FOR_YOU } from './automationRuns';
import './automations-list.css';
import { useRunNow } from './useRunNow';
import { useScrollIntoViewWhenSettled } from './useScrollIntoViewWhenSettled';

const OUTCOME_LABELS: Record<SchedulerRunOutcome, string> = {
  worked: 'Worked',
  failed: 'Failed',
  skipped: 'Skipped',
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
  const where = automationDestination(job, projectName);
  const parts = [agent?.name ?? slug, agent?.engineDisplayName]
    .map((part) => part?.trim())
    .filter(Boolean);
  if (!parts.length) return where;
  parts.push(where.charAt(0).toLowerCase() + where.slice(1));
  return parts
    .filter(
      (part, index) => part?.toLowerCase() !== parts[index - 1]?.toLowerCase(),
    )
    .join(' · ');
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

/** The legend for every strip on the page; Unknown only when one is shown. */
export function OutcomeLegend({ jobs }: { jobs: readonly SchedulerJob[] }) {
  const shown = new Set(
    jobs.flatMap((job) => job.recentOutcomes?.outcomes ?? []),
  );
  const entries = (['worked', 'failed', 'skipped', 'unknown'] as const).filter(
    (outcome) => outcome !== 'unknown' || shown.has(outcome),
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
  /** Whether one this person makes would run. */
  maySetUp: boolean;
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
  isWaiting,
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
  isRunning: (job: SchedulerJob) => boolean;
  /** Its run is held up by a question in its chat. */
  isWaiting: (job: SchedulerJob) => boolean;
  getMissedCount: (name: string) => number;
  pendingAction?: PendingRowAction;
  actions: AutomationRowActions;
  now?: number;
}) {
  const readerZone = browserTimeZone();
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
          projectName={projectName}
          onOpen={onOpen}
          running={isRunning(job)}
          waiting={isWaiting(job)}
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
  projectName,
  onOpen,
  running,
  waiting,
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
  projectName: (id: string) => string | undefined;
  onOpen: (job: SchedulerJob) => void;
  running: boolean;
  waiting: boolean;
  /** This row is the one the person just created. */
  created: boolean;
  missed: number;
  pending: PendingRowAction['action'] | undefined;
  actions: AutomationRowActions;
  now: number;
  readerZone: ReturnType<typeof browserTimeZone>;
}) {
  const { navigate } = useNavigation();
  const menu = useRef<OverflowMenuHandle>(null);
  const gesture = useContextMenuGesture({
    touchHold: false,
    onOpen: (_row, point) =>
      menu.current?.open(point, [
        { key: 'open', label: 'Open automation', onSelect: () => onOpen(job) },
      ]) ?? false,
  });
  const runNow = useRunNow(job, {
    onStarted: () => actions.onRunStarted(job),
    onError: (error) => actions.onRunFailed(job, error),
  });
  const label = jobLabel(job);
  const status = automationStatus(job, running, now);
  const needsYou = (waiting || status === NEEDS_A_DECISION) && !pending;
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
      className="automations-row"
      id={automationRowId(job)}
      data-testid={`job-row-${job.name}`}
      aria-busy={pending ? true : undefined}
      {...gesture}
    >
      <div className="automations-row__main">
        <a
          className="automations-row__name"
          data-item-link=""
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
          {keepMeridiem(nextRunText(job, now, readerZone))}
        </span>
      </div>
      <div className="automations-row__runs">
        {/* "No runs yet" would deny the one that is going. */}
        {!(running && job.recentOutcomes?.outcomes.length === 0) && (
          <OutcomeStrip job={job} />
        )}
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
          className={`automations-row__status automations-row__status--${statusClass(status)}`}
        >
          {createdChip}
          {needsYou ? (
            <LiveStatusGlyph kind="needs-you" />
          ) : (
            <span className="automations-row__status-dot" aria-hidden="true" />
          )}
          {pending
            ? PENDING_WORDS[pending]
            : waiting
              ? WAITING_FOR_YOU
              : status}
        </span>
      )}
      <div className="automations-row__menu">
        <ActionOverflowMenu
          label={`Actions for ${label}`}
          handleRef={menu}
          actions={[
            {
              key: 'run',
              label: 'Run now',
              disabled:
                !!job.projectHold ||
                !!job.wontRun ||
                running ||
                runNow.pending ||
                pending === 'delete',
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
                        disabled:
                          Boolean(pending) ||
                          !!job.wontRun ||
                          job.projectHold === 'unavailable',
                        onSelect: () => actions.onResume(job),
                      },
                ]),
            {
              key: 'edit',
              label: 'Edit',
              disabled: !!job.wontRun || job.projectHold === 'unavailable',
              haspopup: 'dialog' as const,
              onSelect: () => actions.onEdit(job),
            },
            {
              key: 'duplicate',
              label: 'Duplicate',
              haspopup: 'dialog' as const,
              disabled: !actions.maySetUp,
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
