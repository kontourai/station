import type {
  AgentJobProposal,
  AgentWakeUp,
} from '@kontourai/station-contracts/agent-schedule';
import {
  AUTOMATION_PROPOSAL_UNTRUSTED_SINCE_COPY,
  type AutomationProposal,
} from '@kontourai/station-contracts/automation';
import { usePreviewSchedule } from '@kontourai/station-sdk';
import { type ReactNode, useId, useState } from 'react';
import { useAgentSchedule } from '../../hooks/useAgentSchedule';
import {
  PRESENCE_FALLBACK_MS,
  usePresenceList,
} from '../../hooks/usePresenceList';
import { clockTime } from '../../utils/relativeTime';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  AutomationStepList,
  useAutomationStepsEnabled,
  WhenAutomationSteps,
} from '../AutomationStepList';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import { DisclosureToggle } from '../DisclosureToggle';
import { CalendarGlyph, TimeGlyph } from '../icons/Glyph';
import { scheduleText } from './agentScheduleText';
import { ScheduleCardActions } from './ScheduleCardActions';
import './AgentScheduleNotes.css';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { ScheduledCheckBackContext } from '../status/ScheduledCheckBackContext';

const wakeUpKey = (wakeUp: AgentWakeUp) => wakeUp.id;
const proposalKey = (proposal: AgentJobProposal) => proposal.id;
const automationProposalKey = (proposal: AutomationProposal) => proposal.id;
const NO_AUTOMATION_PROPOSALS: readonly AutomationProposal[] = [];

/**
 * What an agent scheduled in this chat, above the composer: a quiet note for
 * each check-back it will make, an approval card for each check-back that
 * waits for the person, and one for each job or Automation it asked the
 * person to create.
 * Rows that arrive or leave while the chat is open grow and collapse in
 * place; nothing shows when nothing is scheduled.
 */
export function AgentScheduleNotes({
  conversationId,
  refreshKey,
  children,
}: {
  children?: ReactNode;
  conversationId: string;
  refreshKey: string;
}) {
  const {
    schedule,
    loaded,
    cancelWakeUp,
    approveWakeUp,
    wakeUpApprovalOutcome,
    declineWakeUp,
    declineProposal,
    approveProposal,
    confirmAutomationProposal,
    automationConfirmation: confirmation,
    automationConfirmationError,
    declineAutomationProposal,
  } = useAgentSchedule(conversationId, refreshKey);
  const wakeUps = usePresenceList(
    schedule.wakeUps,
    wakeUpKey,
    PRESENCE_FALLBACK_MS,
    loaded,
    { transitionExit: true },
  );
  const proposals = usePresenceList(
    schedule.jobProposals,
    proposalKey,
    PRESENCE_FALLBACK_MS,
    loaded,
    { transitionExit: true },
  );
  const automationProposals = usePresenceList(
    schedule.automationProposals ?? NO_AUTOMATION_PROPOSALS,
    automationProposalKey,
    PRESENCE_FALLBACK_MS,
    loaded,
    { transitionExit: true },
  );
  const confirmationFailure = automationConfirmationError
    ? describeStationFailure(automationConfirmationError).body
    : undefined;
  const now = Date.now();
  const wakeUpBusy = approveWakeUp.isPending || declineWakeUp.isPending;
  const automationBusy =
    confirmAutomationProposal.isPending || declineAutomationProposal.isPending;
  const renderCheckBack = (item: AgentWakeUp) => (
    <div className="agent-schedule-notes__note" title={item.note}>
      <TimeGlyph className="agent-schedule-notes__glyph" />
      <span className="agent-schedule-notes__text">
        Checking back at{' '}
        <time dateTime={item.dueAt}>
          {clockTime(Date.parse(item.dueAt), now)}
        </time>
      </span>
      <Button
        size="sm"
        variant="ghost"
        pending={cancelWakeUp.isPending && cancelWakeUp.variables === item.id}
        pendingLabel="Canceling…"
        disabled={cancelWakeUp.isPending}
        aria-label={`Cancel check-back at ${clockTime(Date.parse(item.dueAt), now)}`}
        onClick={() => cancelWakeUp.mutate(item.id)}
      >
        Cancel
      </Button>
    </div>
  );
  const pending =
    loaded && children
      ? schedule.wakeUps.filter((item) => item.state === 'pending')
      : [];
  const nextDue = Math.min(
    ...pending.map((item) => Date.parse(item.dueAt)).filter(Number.isFinite),
  );
  const inPill = Number.isFinite(nextDue);
  const visibleWakeUps = inPill
    ? wakeUps.list.filter(({ item }) => item.state !== 'pending')
    : wakeUps.list;
  const scheduleContext = inPill
    ? {
        nextTime: clockTime(nextDue, now),
        notes: (
          <div className="chat-check-backs">
            {pending.map((item) => (
              <div key={item.id}>{renderCheckBack(item)}</div>
            ))}
          </div>
        ),
      }
    : null;
  return (
    <>
      {(confirmation ||
        wakeUpApprovalOutcome ||
        visibleWakeUps.length > 0 ||
        proposals.list.length > 0 ||
        automationProposals.list.length > 0) && (
        <ul
          className="agent-schedule-notes"
          aria-label="Scheduled in this chat"
        >
          {confirmation ? (
            <li>
              <div className="agent-schedule-card" role="status">
                <p>
                  {confirmation.kind === 'source' ? 'Source' : 'Rule'} saved
                  {confirmation.enabled
                    ? ' and turned on.'
                    : confirmation.kind === 'source'
                      ? ' and still disabled.'
                      : ' and still observing.'}
                </p>
                {confirmation.requestedEnable && !confirmation.enabled ? (
                  <>
                    {confirmation.message ? (
                      <p>{confirmation.message}</p>
                    ) : null}
                    <p>
                      Review the saved {confirmation.kind}{' '}
                      <code className="agent-schedule-card__verbatim">
                        {confirmation.createdId}
                      </code>{' '}
                      with the Station operator.
                    </p>
                  </>
                ) : null}
              </div>
            </li>
          ) : null}
          {automationProposals.list
            .filter(({ item }) => item.id !== confirmation?.proposalId)
            .map(({ item, key, phase }) => (
              <PresenceRow
                key={key}
                phase={phase}
                onSettled={() => automationProposals.settle(key)}
              >
                <AutomationProposalCard
                  proposal={item}
                  busy={automationBusy}
                  confirming={
                    confirmAutomationProposal.isPending &&
                    confirmAutomationProposal.variables?.id === item.id
                  }
                  declining={
                    declineAutomationProposal.isPending &&
                    declineAutomationProposal.variables === item.id
                  }
                  errorMessage={
                    confirmAutomationProposal.variables?.id === item.id
                      ? confirmationFailure
                      : declineAutomationProposal.isError &&
                          declineAutomationProposal.variables === item.id
                        ? "That didn't go through. Try again."
                        : undefined
                  }
                  onConfirm={(enable) =>
                    confirmAutomationProposal.mutate({
                      id: item.id,
                      kind: item.kind,
                      enable,
                    })
                  }
                  onDecline={() => declineAutomationProposal.mutate(item.id)}
                />
              </PresenceRow>
            ))}
          {proposals.list.map(({ item, key, phase }) => (
            <PresenceRow
              key={key}
              phase={phase}
              onSettled={() => proposals.settle(key)}
            >
              <JobProposalCard
                proposal={item}
                now={now}
                busy={approveProposal.isPending || declineProposal.isPending}
                approving={
                  approveProposal.isPending &&
                  approveProposal.variables?.id === item.id
                }
                declining={
                  declineProposal.isPending &&
                  declineProposal.variables === item.id
                }
                failed={
                  (approveProposal.isError &&
                    approveProposal.variables?.id === item.id) ||
                  (declineProposal.isError &&
                    declineProposal.variables === item.id)
                }
                onApprove={() => approveProposal.mutate(item)}
                onDecline={() => declineProposal.mutate(item.id)}
              />
            </PresenceRow>
          ))}
          {wakeUpApprovalOutcome ? (
            <li>
              <div className="agent-schedule-card" role="alert">
                Check-back approval closed. {wakeUpApprovalOutcome}
              </div>
            </li>
          ) : null}
          {visibleWakeUps.map(({ item, key, phase }) => (
            <PresenceRow
              key={key}
              phase={phase}
              onSettled={() => wakeUps.settle(key)}
            >
              {item.state === 'needs_approval' ? (
                <CheckBackApprovalCard
                  wakeUp={item}
                  now={now}
                  busy={wakeUpBusy}
                  approving={
                    approveWakeUp.isPending &&
                    approveWakeUp.variables === item.id
                  }
                  declining={
                    declineWakeUp.isPending &&
                    declineWakeUp.variables === item.id
                  }
                  failed={
                    (approveWakeUp.isError &&
                      !wakeUpApprovalOutcome &&
                      approveWakeUp.variables === item.id) ||
                    (declineWakeUp.isError &&
                      declineWakeUp.variables === item.id)
                  }
                  onApprove={() => approveWakeUp.mutate(item.id)}
                  onDecline={() => declineWakeUp.mutate(item.id)}
                />
              ) : (
                renderCheckBack(item)
              )}
            </PresenceRow>
          ))}
        </ul>
      )}
      <ScheduledCheckBackContext.Provider value={scheduleContext}>
        {children}
      </ScheduledCheckBackContext.Provider>
    </>
  );
}

/**
 * One row of a presence list: it grows in only when it arrived after the
 * list first rendered (`entering`, an animation), and collapses in place
 * when it leaves (`exiting`, a transition). Either end settles it.
 */
function PresenceRow({
  phase,
  onSettled,
  children,
}: {
  phase: 'entering' | 'present' | 'exiting';
  onSettled: () => void;
  children: ReactNode;
}) {
  return (
    <li
      className="agent-schedule-notes__item"
      data-phase={phase}
      inert={phase === 'exiting' || undefined}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) onSettled();
      }}
      onTransitionEnd={(event) => {
        if (
          event.target === event.currentTarget &&
          event.propertyName === 'opacity'
        )
          onSettled();
      }}
    >
      <div className="agent-schedule-notes__clip">{children}</div>
    </li>
  );
}

/**
 * A check-back an agent in an unconfined session asked for: nothing is sent
 * unless the person approves it before it is due. The note is what the
 * agent will be sent back, shown whole.
 */
function CheckBackApprovalCard({
  wakeUp,
  now,
  busy,
  approving,
  declining,
  failed,
  onApprove,
  onDecline,
}: {
  wakeUp: AgentWakeUp;
  now: number;
  busy: boolean;
  approving: boolean;
  declining: boolean;
  failed: boolean;
  onApprove: () => void;
  onDecline: () => void;
}) {
  useDecisionSurface('check-back-approval');
  const at = clockTime(Date.parse(wakeUp.dueAt), now);
  return (
    <section
      className="agent-schedule-card"
      aria-label={`Approve check-back by ${at}`}
    >
      <p className="agent-schedule-card__title">
        <TimeGlyph className="agent-schedule-notes__glyph" />
        <strong>
          Approve check-back by <time dateTime={wakeUp.dueAt}>{at}</time>
        </strong>
      </p>
      <section
        className="agent-schedule-card__note"
        aria-label="Note"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to be scrolled by keyboard.
        tabIndex={0}
      >
        {wakeUp.note}
      </section>
      {failed ? (
        <p className="agent-schedule-card__error" role="alert">
          That didn't go through. Try again.
        </p>
      ) : null}
      <ScheduleCardActions
        acceptLabel="Approve"
        acceptingLabel="Approving…"
        busy={busy}
        accepting={approving}
        declining={declining}
        onAccept={onApprove}
        onDecline={onDecline}
      />
    </section>
  );
}

function JobProposalCard({
  proposal,
  now,
  busy,
  approving,
  declining,
  failed,
  onApprove,
  onDecline,
}: {
  proposal: AgentJobProposal;
  now: number;
  busy: boolean;
  approving: boolean;
  declining: boolean;
  failed: boolean;
  onApprove: () => void;
  onDecline: () => void;
}) {
  useDecisionSurface('job-proposal');
  const { job } = proposal;
  const cron = job.schedule.kind === 'cron' ? job.schedule : null;
  const preview = usePreviewSchedule(cron?.expr ?? null, cron?.timezone);
  const when = scheduleText(job.schedule, now, preview.data?.[0]);
  return (
    <section
      className="agent-schedule-card"
      aria-label={`Proposed job ${job.name}`}
    >
      <p className="agent-schedule-card__title">
        <CalendarGlyph className="agent-schedule-notes__glyph" />
        <strong>Create this scheduled job?</strong>
      </p>
      <dl className="agent-schedule-card__facts">
        <dt>Name</dt>
        <dd className="agent-schedule-card__name">{job.name}</dd>
        <dt>When</dt>
        <dd
          title={
            cron
              ? `${cron.expr}${cron.timezone ? ` (${cron.timezone})` : ''}`
              : undefined
          }
        >
          {when}
        </dd>
        {job.agent ? (
          <>
            <dt>Agent</dt>
            <dd>{job.agent}</dd>
          </>
        ) : null}
        <dt>Instructions</dt>
        <dd
          className="agent-schedule-card__prompt"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to be scrolled by keyboard.
          tabIndex={0}
        >
          {job.prompt}
        </dd>
      </dl>
      {proposal.rationale ? (
        <p className="agent-schedule-card__why">{proposal.rationale}</p>
      ) : null}
      {failed ? (
        <p className="agent-schedule-card__error" role="alert">
          That didn't go through. Try again.
        </p>
      ) : null}
      <ScheduleCardActions
        acceptLabel="Approve"
        acceptingLabel="Creating…"
        busy={busy}
        accepting={approving}
        declining={declining}
        onAccept={onApprove}
        onDecline={onDecline}
      />
    </section>
  );
}

/** The proposal's conditions, as the agent wrote them: field and values. */
function conditionLines(
  where: Readonly<Record<string, string | readonly string[]>>,
): string[] {
  return Object.entries(where).map(
    ([field, value]) =>
      `${field} = ${(typeof value === 'string' ? [value] : value).join(' | ')}`,
  );
}

/**
 * #4830: an Automation source or rule an agent asked for. The sentences in
 * the facts list are Station's own description of what it would do. What
 * the agent wrote (the name, a rule's conditions and instructions, its
 * reason) is never put inside those sentences: it sits apart, under "Written
 * by the agent", whole, with long text in a scrollable disclosure (#4830
 * review). Confirming creates it disabled or observing unless the person
 * ticks "Turn it on now". A warning shows when the chat had read untrusted
 * content before the agent proposed this, or has since.
 */
function AutomationProposalCard({
  proposal,
  busy,
  confirming,
  declining,
  errorMessage,
  onConfirm,
  onDecline,
}: {
  proposal: AutomationProposal;
  busy: boolean;
  confirming: boolean;
  declining: boolean;
  errorMessage: string | undefined;
  onConfirm: (enable: boolean) => void;
  onDecline: () => void;
}) {
  useDecisionSurface('automation-proposal');
  const [enable, setEnable] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const instructionsId = useId();
  const { description } = proposal;
  const what = proposal.kind === 'source' ? 'source' : 'rule';
  const name =
    proposal.kind === 'source' ? proposal.source.name : proposal.rule.name;
  const rule = proposal.kind === 'rule' ? proposal.rule : undefined;
  const stepsEnabled = useAutomationStepsEnabled();
  const untrusted =
    description.untrusted ??
    (proposal.untrustedContentNow
      ? AUTOMATION_PROPOSAL_UNTRUSTED_SINCE_COPY
      : undefined);
  return (
    <section
      className="agent-schedule-card"
      aria-label={`Proposed automation ${what}: ${description.title}`}
    >
      <p className="agent-schedule-card__title">
        <CalendarGlyph className="agent-schedule-notes__glyph" />
        <strong>Add this automation {what}?</strong>
      </p>
      {untrusted ? (
        <p className="agent-schedule-card__untrusted" role="note">
          {untrusted}
        </p>
      ) : null}
      {/* #5869: who outside the repository can start the rule, whether or
          not it runs in steps. */}
      {description.outsideAuthors ? (
        <p className="agent-schedule-card__untrusted" role="note">
          {description.outsideAuthors}
        </p>
      ) : null}
      <dl className="agent-schedule-card__facts">
        <dt>What</dt>
        <dd>{description.title}</dd>
        <dt>Watches</dt>
        <dd>{description.watches}</dd>
        <dt>Opens</dt>
        <dd>
          {description.opens}
          {description.opensSteps ? (
            // #5869: Station's sentence about the steps and the wait shows
            // only while the steps preview is on, as the step list does.
            <WhenAutomationSteps> {description.opensSteps}</WhenAutomationSteps>
          ) : null}
        </dd>
        <dt>Wakes</dt>
        <dd>{description.wakes}</dd>
        <dt>Authority</dt>
        <dd>
          {/* #5869: what a rule in steps may do is said only while the
              steps preview is on; otherwise the card reads as the same
              rule without steps. */}
          {stepsEnabled && description.authoritySteps
            ? description.authoritySteps
            : description.authority}
        </dd>
        <dt>Starts</dt>
        <dd>{enable ? description.ifEnabled : description.startsAs}</dd>
      </dl>
      <section
        className="agent-schedule-card__agent"
        aria-label="Written by the agent"
      >
        <p className="agent-schedule-card__agent-label">Written by the agent</p>
        <dl className="agent-schedule-card__facts">
          <dt>Name</dt>
          <dd className="agent-schedule-card__verbatim">{name}</dd>
          {rule ? (
            <>
              <dt>Conditions</dt>
              <dd>
                <ul className="agent-schedule-card__conditions">
                  {conditionLines(rule.match.where).map((line) => (
                    <li key={line} className="agent-schedule-card__verbatim">
                      {line}
                    </li>
                  ))}
                </ul>
              </dd>
              {rule.episode?.closeOn ? (
                <>
                  <dt>Closes when</dt>
                  <dd>
                    <ul className="agent-schedule-card__conditions">
                      {conditionLines(rule.episode.closeOn.where).map(
                        (line) => (
                          <li
                            key={line}
                            className="agent-schedule-card__verbatim"
                          >
                            {line}
                          </li>
                        ),
                      )}
                    </ul>
                  </dd>
                </>
              ) : null}
              {rule.action.steps ? (
                <WhenAutomationSteps>
                  <dt>Steps</dt>
                  <dd className="agent-schedule-card__verbatim">
                    <AutomationStepList steps={rule.action.steps} />
                  </dd>
                </WhenAutomationSteps>
              ) : null}
            </>
          ) : null}
          {proposal.rationale ? (
            <>
              <dt>Reason</dt>
              <dd className="agent-schedule-card__verbatim">
                {proposal.rationale}
              </dd>
            </>
          ) : null}
        </dl>
        {rule ? (
          <div className="agent-schedule-card__instructions">
            <DisclosureToggle
              expanded={instructionsOpen}
              onToggle={() => setInstructionsOpen((open) => !open)}
              controls={instructionsId}
            >
              Instructions the agent will be given (
              {rule.action.instructions.length.toLocaleString('en-US')}{' '}
              characters)
            </DisclosureToggle>
            {instructionsOpen ? (
              <section
                id={instructionsId}
                className="agent-schedule-card__prompt agent-schedule-card__verbatim"
                aria-label="Instructions the agent will be given"
                // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to be scrolled by keyboard.
                tabIndex={0}
              >
                {rule.action.instructions}
              </section>
            ) : null}
          </div>
        ) : null}
      </section>
      <Checkbox checked={enable} disabled={busy} onChange={setEnable}>
        Turn it on now
      </Checkbox>
      {rule?.sourceProposalId ? (
        <p className="agent-schedule-card__why">
          This rule uses a source proposed in this chat; that source must be
          confirmed before this rule.
        </p>
      ) : null}
      {errorMessage ? (
        <p className="agent-schedule-card__error" role="alert">
          {errorMessage}
        </p>
      ) : null}
      <ScheduleCardActions
        acceptLabel="Confirm"
        acceptingLabel="Creating…"
        busy={busy}
        accepting={confirming}
        declining={declining}
        onAccept={() => onConfirm(enable)}
        onDecline={onDecline}
      />
    </section>
  );
}
