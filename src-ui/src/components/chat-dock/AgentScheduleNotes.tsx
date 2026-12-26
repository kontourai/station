import type {
  AgentJobProposal,
  AgentWakeUp,
} from '@kontourai/station-contracts/agent-schedule';
import {
  AUTOMATION_PROPOSAL_UNTRUSTED_SINCE_COPY,
  type AutomationProposal,
} from '@kontourai/station-contracts/automation';
import { stationControlToolName } from '@kontourai/station-contracts/station-control-refusal';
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
import {
  JobProposalCard,
  type JobProposalOutcome,
  OpenApprovedAutomation,
} from './JobProposalCard';
import { ScheduleCardActions } from './ScheduleCardActions';
import './AgentScheduleNotes.css';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { ScheduledCheckBackContext } from '../status/ScheduledCheckBackContext';

/** The station-control tools that change what a chat has scheduled. */
const SCHEDULE_TOOLS = new Set([
  'schedule_wake_up',
  'cancel_wake_up',
  'propose_job',
]);

interface SchedulePart {
  type?: string;
  toolName?: string;
  state?: string;
  args?: unknown;
  input?: unknown;
}

/** Whether a tool call's text names a scheduling tool, by the call object. */
const callNamesScheduleTool = new WeakMap<object, boolean>();

/**
 * Whether a call is a scheduling tool, or a script that ran one. A script
 * tool runs Station Control tools inside a single call, so the stream never
 * shows the scheduling tool as a call of its own; the script's arguments
 * name it. The arguments are read once per call: a part that was not
 * updated keeps its object across stream updates.
 */
function mayHaveScheduled(part: SchedulePart): boolean {
  if (SCHEDULE_TOOLS.has(stationControlToolName(part.toolName) ?? ''))
    return true;
  let named = callNamesScheduleTool.get(part);
  if (named === undefined) {
    const call = JSON.stringify(part.args ?? part.input ?? '');
    named = [...SCHEDULE_TOOLS].some((tool) => call.includes(tool));
    callNamesScheduleTool.set(part, named);
  }
  return named;
}

/**
 * When the chat's schedule may have changed: a turn started or ended (a
 * check-back sent, a stop), or the running turn finished a call that
 * scheduled something. Not every streamed event: the summary's event count
 * moves on every delta, and each move re-read the schedule.
 */
export function agentScheduleRefreshKey(
  openTurnId: string | undefined,
  parts: readonly SchedulePart[] | undefined,
): string {
  const scheduled = (parts ?? []).filter(
    (part) =>
      part.type === 'tool-invocation' &&
      part.state !== 'call' &&
      part.state !== 'running' &&
      part.state !== 'partial-call' &&
      part.state !== 'outcome-unknown' &&
      mayHaveScheduled(part),
  ).length;
  return `${openTurnId ?? 'idle'}:${scheduled}`;
}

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
  children,
  conversationId,
  chatAgent,
  openTurnId,
  scheduleParts,
}: {
  children?: ReactNode;
  conversationId: string;
  chatAgent?: { name: string; engine?: string };
  openTurnId?: string;
  scheduleParts?: readonly SchedulePart[];
}) {
  const model = useAgentSchedule(
    conversationId,
    agentScheduleRefreshKey(openTurnId, scheduleParts),
  );
  return (
    <ScopedScheduleNotes
      key={model.scheduleScope}
      model={model}
      chatAgent={chatAgent}
    >
      {children}
    </ScopedScheduleNotes>
  );
}

function ScopedScheduleNotes({
  model,
  children,
  chatAgent,
}: {
  model: ReturnType<typeof useAgentSchedule>;
  children?: ReactNode;
  chatAgent?: { name: string; engine?: string };
}) {
  const {
    schedule,
    loaded,
    cancelWakeUp,
    approveWakeUp,
    wakeUpApprovalOutcome,
    declineWakeUp,
    declineProposal,
    scope,
    createProposalJob,
    readProposalReceipt,
    refreshProposals,
    confirmAutomationProposal,
    automationConfirmation: confirmation,
    automationConfirmationError,
    declineAutomationProposal,
  } = model;
  const wakeUps = usePresenceList(
    schedule.wakeUps,
    wakeUpKey,
    PRESENCE_FALLBACK_MS,
    loaded,
    { transitionExit: true },
  );
  const [answers, setAnswers] = useState<
    Record<string, { proposal: AgentJobProposal; outcome: JobProposalOutcome }>
  >({});
  const remember = (
    proposal: AgentJobProposal,
    outcome: JobProposalOutcome,
  ) => {
    setAnswers((previous) =>
      Object.fromEntries(
        Object.entries({
          ...previous,
          [proposal.id]: { proposal, outcome },
        }).slice(-12),
      ),
    );
  };
  const proposals = usePresenceList(
    [
      ...schedule.jobProposals,
      ...Object.values(answers)
        .filter(
          ({ proposal }) =>
            !schedule.jobProposals.some(({ id }) => id === proposal.id),
        )
        .map(({ proposal }) => proposal),
    ],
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
  const approved = scope?.isCurrent()
    ? schedule.jobs.find(
        ({ proposalId, jobId }) => jobId && !(proposalId in answers),
      )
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
        approved ||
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
          {approved?.jobId && scope && (
            <li>
              <section
                className="agent-schedule-card"
                aria-label="Created automation"
              >
                <p className="agent-schedule-card__title">
                  Automation created.
                </p>
                <OpenApprovedAutomation
                  jobId={approved.jobId}
                  scope={scope}
                  readReceipt={() => readProposalReceipt(approved.proposalId)}
                />
              </section>
            </li>
          )}
          {proposals.list.map(({ item, key, phase }) => (
            <PresenceRow
              key={key}
              phase={phase}
              onSettled={() => proposals.settle(key)}
            >
              {scope?.isCurrent() && (
                <JobProposalCard
                  proposal={item}
                  scope={scope}
                  chatAgent={chatAgent}
                  outcome={answers[item.id]?.outcome}
                  create={createProposalJob}
                  readReceipt={() => readProposalReceipt(item.id)}
                  onOutcome={(outcome) => {
                    if (!scope.isCurrent()) return;
                    remember(item, outcome);
                    refreshProposals();
                  }}
                  onDecline={async () => {
                    if (!scope.isCurrent()) return false;
                    const result = (await declineProposal.mutateAsync(
                      item.id,
                    )) as { declined?: boolean };
                    return result.declined === true;
                  }}
                />
              )}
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
              {rule.action.kind === 'dispatch-task' && rule.action.steps ? (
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

export default AgentScheduleNotes;
