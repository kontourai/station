import type {
  AgentJobProposal,
  AgentWakeUp,
} from '@kontourai/station-contracts/agent-schedule';
import {
  automationTargetConversationId,
  type SchedulerJob,
} from '@kontourai/station-contracts/scheduler';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import type { ReactNode } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { schedulerJobDialogStore } from '../../contexts/scheduler-job-dialog-store';
import { useAgentSchedule } from '../../hooks/useAgentSchedule';
import {
  PRESENCE_FALLBACK_MS,
  usePresenceList,
} from '../../hooks/usePresenceList';
import {
  useRunJob,
  useScheduledConversationTargetCapability,
  useSchedulerJobs,
  useSchedulerStatus,
  useToggleJob,
} from '../../hooks/useScheduler';
import { clockTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import { CalendarGlyph, EditGlyph, PlayGlyph, TimeGlyph } from '../icons/Glyph';
import { jobLabel } from '../scheduler/jobName';
import { formatSchedule } from '../scheduler/scheduleValue';
import { Toggle } from '../Toggle';
import './SessionScheduledSection.css';
import {
  automationFlag,
  automationStatus,
} from '../../views/schedule/automationRow';

type ScheduledRow =
  | { kind: 'wake-up'; key: string; wakeUp: AgentWakeUp }
  | { kind: 'resume'; key: string; threadId: string; dueAt: string }
  | { kind: 'proposal'; key: string; proposal: AgentJobProposal }
  | {
      kind: 'job';
      key: string;
      name: string;
      jobId?: string;
      current: boolean;
    };

const rowKey = (row: ScheduledRow) => row.key;

/**
 * The "This chat" card's Automations section: everything that will act on
 * this conversation later, or that it set up. Check-backs the agent
 * scheduled, a usage-limit resume waiting for its reset, job proposals
 * waiting for the person, automations whose runs land in this chat, and
 * older jobs the person approved from here. Each row offers what its own
 * route allows: Cancel, or Run now / on-off / Edit for an automation. When
 * the host runs automations in a chat, it offers a new one for this chat even
 * with nothing listed; otherwise it is hidden when there is nothing to list.
 */
export function SessionScheduledSection({
  conversationId,
  chatAgent,
  wrap,
}: {
  conversationId: string;
  chatAgent?: { name: string; engine?: string };
  /** The sheet closes itself before a navigation. */
  wrap: (action: () => void) => void;
}) {
  const { schedule, loaded, cancelWakeUp, holdResume } =
    useAgentSchedule(conversationId);
  const { navigate } = useNavigation();
  const authority = useHostRequestAuthorityScope();
  const maySetUp = useSchedulerStatus().data?.maySetUp !== false;
  const targetsSupported =
    useScheduledConversationTargetCapability().data === true;
  const rows: ScheduledRow[] = [
    ...schedule.wakeUps.map((wakeUp) => ({
      kind: 'wake-up' as const,
      key: `wake-up:${wakeUp.id}`,
      wakeUp,
    })),
    ...(schedule.usageLimitResume?.autoResume
      ? [
          {
            kind: 'resume' as const,
            key: `resume:${schedule.usageLimitResume.threadId}`,
            threadId: schedule.usageLimitResume.threadId,
            dueAt: schedule.usageLimitResume.dueAt,
          },
        ]
      : []),
    ...schedule.jobProposals.map((proposal) => ({
      kind: 'proposal' as const,
      key: `proposal:${proposal.id}`,
      proposal,
    })),
    ...(schedule.automations ?? []).map(({ name, jobId }) => ({
      kind: 'job' as const,
      key: `job:${jobId ?? name}`,
      name,
      jobId,
      current: true,
    })),
    ...schedule.jobs
      .filter(
        (job) =>
          !job.jobId ||
          !schedule.automations?.some(({ jobId }) => jobId === job.jobId),
      )
      .map(({ proposalId, name, jobId }) => ({
        kind: 'job' as const,
        key: `approval:${proposalId}`,
        name,
        jobId,
        current: false,
      })),
  ];
  const shown = usePresenceList(rows, rowKey, PRESENCE_FALLBACK_MS, loaded, {
    transitionExit: true,
  });
  if (shown.list.length === 0 && !targetsSupported) return null;
  const now = Date.now();
  return (
    <section
      className="session-scheduled"
      aria-labelledby="session-scheduled-title"
    >
      <div className="session-scheduled__header">
        <h3 id="session-scheduled-title" className="session-scheduled__title">
          Automations
        </h3>
        <span className="session-scheduled__links">
          {targetsSupported && authority && maySetUp ? (
            <button
              type="button"
              className="session-context-card__link session-scheduled__all"
              onClick={() =>
                wrap(() =>
                  schedulerJobDialogStore.open({
                    authority,
                    prefill: { conversationId, chatAgent },
                  }),
                )
              }
            >
              New automation
            </button>
          ) : null}
          <button
            type="button"
            className="session-context-card__link session-scheduled__all"
            onClick={() => wrap(() => navigate('/automations'))}
          >
            All automations
          </button>
        </span>
      </div>
      {shown.list.length === 0 ? null : (
        <ul className="session-scheduled__rows">
          {shown.list.map(({ item, key, phase }) => (
            <li
              key={key}
              className="session-scheduled__item"
              data-phase={phase}
              inert={phase === 'exiting' || undefined}
              onAnimationEnd={(event) => {
                if (event.target === event.currentTarget) shown.settle(key);
              }}
              onTransitionEnd={(event) => {
                if (
                  event.target === event.currentTarget &&
                  event.propertyName === 'opacity'
                )
                  shown.settle(key);
              }}
            >
              <div className="session-scheduled__clip">
                {item.kind === 'wake-up' ? (
                  <Row
                    glyph={<TimeGlyph className="session-scheduled__glyph" />}
                    name={item.wakeUp.note}
                    when={
                      item.wakeUp.state === 'needs_approval'
                        ? 'Needs your approval'
                        : `Check-back at ${clockTime(Date.parse(item.wakeUp.dueAt), now)}`
                    }
                    actions={
                      item.wakeUp.state === 'needs_approval' ? undefined : (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={cancelWakeUp.isPending}
                          onClick={() => cancelWakeUp.mutate(item.wakeUp.id)}
                        >
                          Cancel
                        </Button>
                      )
                    }
                  />
                ) : item.kind === 'resume' ? (
                  <Row
                    glyph={<TimeGlyph className="session-scheduled__glyph" />}
                    name="Resume after usage limit"
                    when={`At ${clockTime(Date.parse(item.dueAt), now)}`}
                    actions={
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={holdResume.isPending}
                        onClick={() => holdResume.mutate(item.threadId)}
                      >
                        Cancel
                      </Button>
                    }
                  />
                ) : item.kind === 'proposal' ? (
                  <Row
                    glyph={
                      <CalendarGlyph className="session-scheduled__glyph" />
                    }
                    name={
                      item.proposal.job.displayName ??
                      item.proposal.job.name ??
                      'New automation'
                    }
                    when="Needs your approval"
                  />
                ) : (
                  <JobRow
                    name={item.name}
                    jobId={item.jobId}
                    conversationId={item.current ? conversationId : undefined}
                    authority={authority}
                    now={now}
                    onEdit={(job, jobId) => {
                      if (authority?.isCurrent())
                        wrap(() =>
                          schedulerJobDialogStore.open({
                            authority,
                            job,
                            jobId,
                          }),
                        );
                    }}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Row({
  glyph,
  name,
  when,
  live,
  actions,
}: {
  glyph: ReactNode;
  name: string;
  when: string;
  live?: boolean;
  actions?: ReactNode;
}) {
  return (
    <div className="session-scheduled__row">
      <span className="session-scheduled__icon" data-live={live || undefined}>
        {glyph}
      </span>
      <span className="session-scheduled__text">
        <span className="session-scheduled__name" title={name}>
          {name}
        </span>
        <span className="session-scheduled__when">{when}</span>
      </span>
      {actions ? (
        <span className="session-scheduled__actions">{actions}</span>
      ) : null}
    </div>
  );
}

function jobWhen(job: SchedulerJob, now: number): string {
  const next = job.nextRun ? Date.parse(job.nextRun) : Number.NaN;
  const cadence =
    job.schedule?.kind === 'every'
      ? formatSchedule(job.schedule)
      : job.schedule?.kind === 'at'
        ? `Once at ${clockTime(job.schedule.timeMs, now)}`
        : Number.isFinite(next)
          ? `Next at ${clockTime(next, now)}`
          : 'Scheduled';
  // The Automations list's own words: its state when it is not Active, and
  // its flag ("Last 2 runs didn't work", "Paused itself after …").
  const status = automationStatus(job, false, now);
  const flag = automationFlag(job);
  return [
    cadence,
    status !== 'Active' && !job.pausedItself ? status : null,
    flag,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** An automation for this chat, read from the scheduler's own list. */
function JobRow({
  name,
  jobId,
  conversationId,
  authority,
  now,
  onEdit,
}: {
  name: string;
  jobId?: string;
  conversationId?: string;
  authority: ReturnType<typeof useHostRequestAuthorityScope>;
  now: number;
  onEdit: (job: SchedulerJob, jobId: string) => void;
}) {
  const jobs = useSchedulerJobs();
  const runJob = useRunJob();
  const toggleJob = useToggleJob();
  const job = jobId
    ? jobs.data?.find(
        (candidate) =>
          candidate.name === name &&
          candidate.unattendedPrincipal?.jobId === jobId,
      )
    : undefined;
  // Deleted since, or the list is not readable here: nothing to act on.
  if (!job)
    return (
      <Row
        glyph={<CalendarGlyph className="session-scheduled__glyph" />}
        name={name}
        when={
          !jobId || jobs.isError
            ? 'Unavailable'
            : jobs.isSuccess
              ? 'Deleted'
              : ' '
        }
      />
    );
  const actionable =
    !job.wontRun &&
    jobId &&
    authority &&
    conversationId &&
    authority.isCurrent() &&
    automationTargetConversationId(job.target) === conversationId;
  return (
    <Row
      glyph={<CalendarGlyph className="session-scheduled__glyph" />}
      name={jobLabel(job)}
      when={jobWhen(job, now)}
      live={Boolean(actionable && job.enabled)}
      actions={
        actionable ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Run ${jobLabel(job)} now`}
              title="Run now"
              disabled={runJob.isPending}
              onClick={() => {
                if (authority.isCurrent())
                  runJob.mutate({
                    target: job.name,
                    jobId,
                    requestKey: randomCorrelationId(),
                    requestScope: authority,
                  });
              }}
            >
              <PlayGlyph className="session-scheduled__glyph" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Edit ${jobLabel(job)}`}
              title="Edit"
              onClick={() => onEdit(job, jobId)}
            >
              <EditGlyph className="session-scheduled__glyph" />
            </Button>
            {/* Wrapped, so the phone touch floor for a row's direct
              controls leaves the switch's own track alone; the wrapper
              carries the 44px target instead. */}
            <span className="session-scheduled__switch">
              <Toggle
                size="sm"
                checked={job.enabled}
                disabled={toggleJob.isPending}
                label={`${jobLabel(job)} on`}
                onChange={(enabled) => {
                  if (authority.isCurrent())
                    toggleJob.mutate({
                      target: job.name,
                      enabled,
                      jobId,
                      requestScope: authority,
                    });
                }}
              />
            </span>
          </>
        ) : undefined
      }
    />
  );
}
