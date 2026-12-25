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
import { ChatName } from '../../components/scheduler/ChatName';
import { scheduleForJob } from '../../components/scheduler/scheduleValue';
import type { AgentData } from '../../contexts/AgentsContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { automationChatId } from '../../hooks/useAutomationChat';
import { agentRunsOn } from '../../lib/agentRunsOn';
import { describeProviderDefaultFailure } from '../../utils/providerDefaultFailure';
import { runInstant } from '../../utils/runTime';
import type { EngineCondition } from './automationEngine';
import {
  automationAgentSlug,
  automationDestination,
  projectHoldText,
} from './automationRow';
import { automationLimits, pausedReasonLine } from './automationRuns';
import { ScheduleReadBack } from './ScheduleReadBack';

/** "Fri 20 Nov, 8:00 AM": a moment in the reader's zone. */
export function runMoment(time: number): string {
  return runInstant(time, { weekday: true, date: true });
}

const pausedTitle = (failures: number) =>
  `Paused itself after ${failures} runs in a row that didn't work`;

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
      title={pausedTitle(paused.failures)}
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

/**
 * The newest run stopped at a tool nobody was there to allow: what a person can
 * do about it now. Takes the place of the pause notice when that is what
 * paused it.
 */
export function ToolNotAllowedNotice({
  reason,
  paused,
  finding,
  onUseOwnChat,
  onEdit,
}: {
  reason: string;
  paused: SchedulerJob['pausedItself'];
  /**
   * Station hasn't said yet whether it runs anything in chats. The step waits
   * for it, in its place: one that turned into another could be pressed for it.
   */
  finding?: boolean;
  /** Absent on a Station that runs nothing in chats. */
  onUseOwnChat?: () => void;
  onEdit?: () => void;
}) {
  // Until Station knows, its own chat keeps its place without being offered.
  const ownChat = finding || onUseOwnChat !== undefined;
  const whileFinding = finding ? 'automation-page__finding' : undefined;
  return (
    <PageCallout
      calloutId="automation-tool-not-allowed"
      className="automation-page__callout"
      tone="error"
      ariaLabel="Why it stopped"
      title={paused ? pausedTitle(paused.failures) : reason}
      action={
        (ownChat || onEdit) && (
          <span className="automation-page__steps">
            {ownChat && (
              <Button
                variant="ghost"
                tone="link"
                className={whileFinding}
                onClick={onUseOwnChat}
              >
                Use its own chat
              </Button>
            )}
            {onEdit && (
              <Button variant="ghost" tone="link" onClick={onEdit}>
                Edit
              </Button>
            )}
          </span>
        )
      }
    >
      {paused && <p>{reason}</p>}
      <p className={whileFinding}>
        {ownChat
          ? 'In its own chat, it can ask you.'
          : 'Change what it should do, so that it can work without this.'}
      </p>
    </PageCallout>
  );
}

/** In the place of the notice above, once it was moved into its own chat. */
export function MovedToOwnChatNotice({
  paused,
  onRunNow,
  minHeight,
}: {
  paused: boolean;
  onRunNow?: () => void;
  /** As tall as what it replaces, so the page below stays where it is. */
  minHeight?: number;
}) {
  return (
    <div style={{ minHeight }} className="automation-page__callout">
      <PageCallout
        calloutId="automation-moved-to-own-chat"
        tone="positive"
        role="status"
        ariaLabel="It runs in its own chat now"
        title="From the next run, it asks in its own chat."
        action={onRunNow && <Button onClick={onRunNow}>Run now</Button>}
      >
        {paused && 'It stays paused until you resume it.'}
      </PageCallout>
    </div>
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
        holdReason={job.projectHold && projectHoldText[job.projectHold]}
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
  chatName,
  condition,
  onOpenChat,
}: {
  job: SchedulerJob;
  agent: AgentData | undefined;
  /** The chat it answers in, when that is one a person chose. */
  chatName?: string;
  condition: EngineCondition;
  onOpenChat: (conversationId: string) => void;
}) {
  const { projects } = useProjects();
  const results = automationDestination(
    job,
    (id) => projects.find((project) => project.id === id)?.name,
  );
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
        <dd>
          {agent?.name ??
            // The chat decides; an Agent stored beside it isn't used.
            (automationChatId(job) ? undefined : automationAgentSlug(job)) ??
            "The chat's agent"}
        </dd>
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
        <dd className={chatName && 'automation-page__chat'}>
          {chatName ? <ChatName name={chatName} /> : results}
          {resultsChat && (
            <>
              {' '}
              <Button
                variant="ghost"
                tone="link"
                aria-label={chatName && `Open “${chatName}”`}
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
