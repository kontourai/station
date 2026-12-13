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
import { agentRunsOn } from '../../lib/agentRunsOn';
import { describeProviderDefaultFailure } from '../../utils/providerDefaultFailure';
import { runInstant } from '../../utils/runTime';
import type { EngineCondition } from './automationEngine';
import { automationAgentSlug } from './automationRow';
import { automationLimits, pausedReasonLine } from './automationRuns';
import { ScheduleReadBack } from './ScheduleReadBack';

/** "Fri 20 Nov, 8:00 AM": a moment in the reader's zone. */
export function runMoment(time: number): string {
  return runInstant(time, { weekday: true, date: true });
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
  return (
    <PageSection title="When" className="automation-page__card">
      <ScheduleReadBack
        schedule={scheduleForJob(job)}
        paused={paused}
        finished={finished}
        nextRun={job.nextRun}
      />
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
  const engine = agent ? agentRunsOn(agent).text : '';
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
              {engine}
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
