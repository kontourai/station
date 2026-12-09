import {
  MODEL_PROVIDER_AMBIGUOUS_ACTION,
  MODEL_PROVIDER_AMBIGUOUS_OWNER_GUIDANCE,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { Button } from '../../components/Button';
import { WarningGlyph } from '../../components/icons/Glyph';
import { PageCallout } from '../../components/PageCallout';
import { PageSection } from '../../components/PageSection';
import { useCanManageProviders } from '../../components/ProviderAmbiguityRecovery';
import { scheduleForJob } from '../../components/scheduler/scheduleValue';
import type { AgentData } from '../../contexts/AgentsContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { usePreviewSchedule } from '../../hooks/useScheduler';
import { describeProviderDefaultFailure } from '../../utils/providerDefaultFailure';
import type { EngineCondition } from './automationEngine';
import { automationAgentSlug, scheduleSentence } from './automationRow';
import {
  automationLimits,
  nextRunTimes,
  pausedReasonLine,
} from './automationRuns';

/** "Fri 20 Nov, 8:00 AM": a moment in the reader's zone. */
export function runMoment(time: number): string {
  return new Date(time).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** The notice for a pause Station made, with the one step that fixes it. */
export function PausedNotice({
  paused,
  condition,
}: {
  paused: NonNullable<SchedulerJob['pausedItself']>;
  condition: EngineCondition;
}) {
  const { navigate } = useNavigation();
  const canManageProviders = useCanManageProviders('active-station');
  const providerRefusal = describeProviderDefaultFailure(
    paused.reason ?? '',
    paused.reasonCode,
  );
  const step = providerRefusal
    ? canManageProviders
      ? {
          label: MODEL_PROVIDER_AMBIGUOUS_ACTION.label,
          path: MODEL_PROVIDER_AMBIGUOUS_ACTION.href,
        }
      : undefined
    : condition.step;
  return (
    <PageCallout
      calloutId="automation-paused-itself"
      className="automation-page__callout"
      tone="error"
      ariaLabel="Why it paused"
      title={`Paused itself after ${paused.failures} runs in a row that didn't work`}
      action={
        step ? (
          <Button variant="primary" onClick={() => navigate(step.path)}>
            {step.label}
          </Button>
        ) : providerRefusal ? (
          <span className="automation-page__muted">
            {MODEL_PROVIDER_AMBIGUOUS_OWNER_GUIDANCE}
          </span>
        ) : undefined
      }
    >
      {pausedReasonLine(paused)}
    </PageCallout>
  );
}

/** When it runs: the rule in its own zone, then the next runs. */
export function AutomationWhen({
  job,
  paused,
  finished,
}: {
  job: SchedulerJob;
  paused: boolean;
  finished: boolean;
}) {
  const cron =
    job.schedule?.kind === 'cron' ? job.schedule.expr : (job.cron ?? null);
  const timezone =
    job.schedule?.kind === 'cron' ? job.schedule.timezone : undefined;
  // A paused automation still says when it resumes, so the preview is asked
  // for whether or not it is on.
  const preview = usePreviewSchedule(cron, timezone);
  const compact = useIsMobile();
  const upcoming = nextRunTimes(
    { ...job, enabled: true },
    preview.data,
    Date.now(),
  ).slice(0, compact ? 3 : undefined);
  const resumes = upcoming[0];
  return (
    <PageSection title="When" className="automation-page__card">
      <p className="automation-page__when">
        {scheduleSentence(scheduleForJob(job), undefined)}
      </p>
      {paused ? (
        <p className="automation-page__muted">
          No runs while paused.
          {resumes
            ? ` Resumes with the next ${new Date(resumes).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.`
            : ''}
        </p>
      ) : finished || upcoming.length === 0 ? null : (
        <ol className="automation-page__next" aria-label="Next runs">
          {upcoming.map((time) => (
            <li key={time} aria-label={runMoment(time)}>
              <span className="automation-page__next-day">
                {new Date(time).toLocaleDateString(undefined, {
                  weekday: 'short',
                  day: 'numeric',
                  month: 'short',
                })}
              </span>
              <span className="automation-page__muted">
                {new Date(time).toLocaleTimeString(undefined, {
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </span>
            </li>
          ))}
        </ol>
      )}
    </PageSection>
  );
}

/** Who runs it: the agent, its engine, where results go, and the limits. */
export function WhoRunsIt({
  job,
  agent,
  condition,
  onOpenChat,
}: {
  job: SchedulerJob;
  agent: AgentData | undefined;
  condition: EngineCondition;
  onOpenChat: (conversationId: string) => void;
}) {
  const { projects } = useProjects();
  const projectName = job.projectId
    ? projects.find((project) => project.id === job.projectId)?.name
    : undefined;
  const results = job.projectId
    ? `A new task in ${projectName ?? 'a project'}`
    : job.target?.kind === 'dedicated'
      ? 'Its own chat'
      : job.target
        ? 'A chat'
        : 'An output file';
  const resultsChat =
    job.target?.conversationId && !job.projectId
      ? job.target.conversationId
      : undefined;
  // An agent with no engine binding runs on Station's own engine.
  const engineName =
    agent?.engineDisplayName ??
    (agent?.execution?.agentConnectionId ? undefined : 'Station');
  const engine = agent
    ? [engineName, agent.model].filter(Boolean).join(' · ')
    : '';
  return (
    <PageSection
      title="Who runs it"
      className="automation-page__card automation-page__who"
    >
      <dl className="automation-page__facts">
        <dt>Agent</dt>
        <dd>{agent?.name ?? automationAgentSlug(job) ?? "The chat's agent"}</dd>
        {agent && (
          <>
            <dt>Engine</dt>
            <dd>
              {engine || 'Station'}
              {condition.flag && (
                <span className="automation-page__flag">
                  <WarningGlyph /> {condition.flag}
                </span>
              )}
              {condition.reason && (
                <span className="automation-page__flag automation-page__flag--line">
                  <WarningGlyph /> {condition.reason}
                </span>
              )}
            </dd>
          </>
        )}
        <dt>Results</dt>
        <dd>
          {results}
          {resultsChat && (
            <>
              {' '}
              <Button
                variant="ghost"
                tone="link"
                onClick={() => onOpenChat(resultsChat)}
              >
                Open
              </Button>
            </>
          )}
        </dd>
        {(job.target || job.projectId) && (
          <>
            <dt>Approvals</dt>
            <dd>Asks first, like any chat</dd>
          </>
        )}
      </dl>
      <ul className="automation-page__limits">
        {automationLimits(job).map((limit) => (
          <li key={limit}>{limit}</li>
        ))}
      </ul>
    </PageSection>
  );
}
