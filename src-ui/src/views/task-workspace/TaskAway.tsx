import type {
  ProjectSupervisionView,
  TaskAwayPlan,
  TaskAwayView,
} from '@kontourai/station-contracts/project-supervision';
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import {
  AgentGlyph,
  ArrowLeftGlyph,
  ArrowRightGlyph,
  ChecklistGlyph,
  ClockGlyph,
  InfoGlyph,
  MessageGlyph,
  PlayGlyph,
  PlusGlyph,
  QuestionGlyph,
  SendGlyph,
} from '../../components/icons/Glyph';
import { StatusChip } from '../../components/StatusChip';
import { LastingState } from '../../components/state';
import { navigationStore } from '../../contexts/navigation-store';
import { plural } from '../../utils/plural';
import { absoluteTime, messageTime } from '../../utils/relativeTime';
import type { AwayAction } from './useTaskSupervision';
import '../../components/detail-layout.css';

function ReviewedPlan({ plan }: { plan: TaskAwayPlan }) {
  return (
    <>
      <strong>{plan.goal || 'Goal missing'}</strong>
      {plan.requirements.length > 0 && (
        <ul aria-label="Done when">
          {plan.requirements.map((text, index) => (
            <li key={`${index}:${text}`}>{text}</li>
          ))}
        </ul>
      )}
      <div className="task-away__people">
        <div>
          <span className="task-away__avatar">
            <MessageGlyph />
          </span>
          <span className="detail-meta">Lead chat</span>
          <strong>{plan.lead}</strong>
        </div>
        <span className="task-away__connection" aria-hidden="true" />
        <div>
          <span className="task-away__avatar">
            <AgentGlyph />
          </span>
          <span className="detail-meta">Coordinator</span>
          <strong>{plan.coordinator}</strong>
        </div>
      </div>
    </>
  );
}

function OpenWork({ away }: { away: TaskAwayView }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      {away.questions.length > 0 && (
        <ul aria-label="Open questions">
          {away.questions.map((question, index) => (
            <li key={`${index}:${question}`}>{question}</li>
          ))}
        </ul>
      )}
      {away.decisions.length > 0 && (
        <DisclosureToggle
          controls={id}
          expanded={open}
          onToggle={() => setOpen(!open)}
        >
          Decisions ({away.decisions.length})
        </DisclosureToggle>
      )}
      {open && away.decisions.length > 0 && (
        <ul id={id} aria-label="Standing decisions">
          {away.decisions.map((text, index) => (
            <li key={`${index}:${text}`}>{text}</li>
          ))}
        </ul>
      )}
    </>
  );
}

function AnswerQuestions() {
  return (
    <Button
      variant="primary"
      onClick={() => navigationStore.updateParams({ taskView: 'plan' })}
    >
      <QuestionGlyph /> Answer questions
    </Button>
  );
}

export function TaskAway({
  view,
  busy,
  stale,
  submit,
}: {
  view: ProjectSupervisionView;
  busy: boolean;
  stale: boolean;
  submit: (action: AwayAction) => void;
}) {
  const [reviewed, setReviewed] = useState<string>();
  const [replacing, setReplacing] = useState<number>();
  const [showPlan, setShowPlan] = useState(false);
  const planId = useId();
  const [hours, setHours] = useState(4);
  const [maxWakes, setMaxWakes] = useState(3);
  const { away, intent } = view;
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const snapshot = intent?.away;
  const cancelled = intent?.state === 'cancelled';
  const report = !!snapshot && (!cancelled || replacing !== intent.generation);
  const setup = !report && (!intent || cancelled);
  const showLimits =
    setup &&
    !!away?.plan &&
    !away.questions.length &&
    reviewed === away.plan.revision &&
    !away.blocked &&
    !stale;
  const step = report ? 'report' : showLimits ? 'limits' : 'plan';
  const previousStep = useRef(step);
  useLayoutEffect(() => {
    if (step !== previousStep.current) {
      stepHeading.current?.focus({ preventScroll: true });
      stepHeading.current?.scrollIntoView?.({ block: 'nearest' });
    }
    previousStep.current = step;
  }, [step]);
  if (!away) return null;
  const heading = (title: string, state?: ReactNode) => (
    <div className="detail-heading">
      <h4 ref={stepHeading} tabIndex={-1}>
        {title}
      </h4>
      {state}
    </div>
  );
  const canStart = !busy && !stale && !away.blocked && !!away.plan;
  const active = intent?.state === 'active';
  const queued = view.wakes.filter(
    (wake) =>
      wake.generation === snapshot?.generation && wake.state === 'queued',
  ).length;
  const changed =
    snapshot && away.plan && snapshot.revision !== away.plan.revision;
  const expired = intent && view.serverNow >= intent.policy.stopAt;
  const spent = intent && queued >= intent.policy.maxWakes;
  const ended = !active || expired || spent;
  const notice =
    !stale &&
    !ended &&
    (changed ? 'Handoff changed. Stop and review it again.' : away.blocked);
  const status = stale
    ? 'Last saved report'
    : cancelled
      ? 'Follow-ups stopped'
      : expired
        ? 'Time limit reached'
        : spent
          ? 'Follow-up limit reached'
          : !active
            ? 'Follow-ups paused'
            : away.working
              ? 'Lead working'
              : 'Waiting for progress';
  return (
    <>
      {report && snapshot && intent && (
        <section aria-label="While you were away" className="task-away">
          {heading(
            'While you were away',
            !notice && (
              <StatusChip
                role="status"
                tone={
                  stale || cancelled ? 'neutral' : ended ? 'caution' : 'active'
                }
                running={!stale && !ended && away.working}
              >
                {status}
              </StatusChip>
            ),
          )}
          {away.summary && <p>{away.summary}</p>}
          <LastingState>{notice && <strong>{notice}</strong>}</LastingState>
          <div className="task-away__usage">
            <span className="detail-meta">
              <SendGlyph /> {queued} of{' '}
              {plural(intent.policy.maxWakes, 'follow-up')} used
            </span>
            {!cancelled && (
              <span
                className="detail-meta"
                title={absoluteTime(intent.policy.stopAt)}
              >
                <ClockGlyph /> {ended ? 'Deadline' : 'Until'}{' '}
                {messageTime(intent.policy.stopAt, view.serverNow)}
              </span>
            )}
          </div>
          {intent.attention && <p>{intent.attention}</p>}
          {changed && ended && <p>Handoff changed. Check the latest work.</p>}
          {away.working && ended && !stale && <p>The lead is still working.</p>}
          <DisclosureToggle
            controls={planId}
            expanded={showPlan}
            onToggle={() => setShowPlan(!showPlan)}
          >
            <span title={absoluteTime(snapshot.startedAt)}>
              Handed off {messageTime(snapshot.startedAt, view.serverNow)}
            </span>
          </DisclosureToggle>
          {showPlan && (
            <div id={planId} className="task-away__plan">
              <ReviewedPlan plan={snapshot} />
              {intent.observation && (
                <p>Last check · {intent.observation.reason}</p>
              )}
              <div className="task-supervision-actions">
                <Button
                  variant="ghost"
                  tone="link"
                  onClick={() =>
                    navigationStore.updateParams({ taskView: 'plan' })
                  }
                >
                  <ChecklistGlyph /> Open plan
                </Button>
                <Button
                  variant="ghost"
                  tone="link"
                  onClick={() =>
                    navigationStore.updateParams({ taskView: 'work-chats' })
                  }
                >
                  <MessageGlyph /> Work chats
                </Button>
              </div>
            </div>
          )}
          <OpenWork away={away} />
          <div className="task-supervision-actions">
            {away.questions.length > 0 && <AnswerQuestions />}
            {cancelled ? (
              <Button
                disabled={busy || stale}
                onClick={() => {
                  setReviewed(undefined);
                  setReplacing(intent.generation);
                }}
              >
                <PlusGlyph /> New handoff
              </Button>
            ) : active ? (
              <Button
                disabled={busy}
                onClick={() => submit({ action: 'stop-away' })}
              >
                {ended ? 'End handoff' : 'Stop follow-ups'}
              </Button>
            ) : null}
          </div>
        </section>
      )}
      {setup && (
        <section aria-label="Finish while I’m away" className="task-away">
          {heading(showLimits ? 'Follow-up limits' : 'Finish while I’m away')}
          {!showLimits ? (
            <>
              {away.plan && (
                <div className="task-away__plan">
                  <ReviewedPlan plan={away.plan} />
                </div>
              )}
              {away.blocked && <p>{away.blocked}</p>}
              <OpenWork away={away} />
              <div className="task-supervision-actions">
                {snapshot && (
                  <Button onClick={() => setReplacing(undefined)}>
                    <ArrowLeftGlyph /> Back to report
                  </Button>
                )}
                {away.questions.length ? (
                  <AnswerQuestions />
                ) : (
                  <Button
                    variant="primary"
                    disabled={!canStart}
                    onClick={() => setReviewed(away.plan?.revision)}
                  >
                    Set limits <ArrowRightGlyph />
                  </Button>
                )}
              </div>
            </>
          ) : (
            <>
              <strong>{away.plan?.goal}</strong>
              <span className="detail-meta">
                <AgentGlyph /> Coordinator · {away.plan?.coordinator}
              </span>
              <div className="task-away__limits">
                <ChoiceMenu
                  appearance="action"
                  label="Follow up for"
                  icon={<ClockGlyph />}
                  value={String(hours)}
                  disabled={busy}
                  options={[1, 4, 8, 24].map((n) => ({
                    id: String(n),
                    label: plural(n, 'hour'),
                  }))}
                  onChange={(value) => setHours(Number(value))}
                />
                <ChoiceMenu
                  appearance="action"
                  label="Maximum follow-ups"
                  icon={<SendGlyph />}
                  value={String(maxWakes)}
                  disabled={busy}
                  options={Array.from({ length: 12 }, (_, i) => ({
                    id: String(i + 1),
                    label: plural(i + 1, 'follow-up'),
                  }))}
                  onChange={(value) => setMaxWakes(Number(value))}
                />
              </div>
              <p className="task-away__note">
                <InfoGlyph />
                <span>
                  Only coordinator follow-ups are limited. Charges may apply.
                </span>
              </p>
              <div className="task-supervision-actions">
                <Button disabled={busy} onClick={() => setReviewed(undefined)}>
                  <ArrowLeftGlyph /> Back
                </Button>
                <Button
                  variant="primary"
                  disabled={!canStart}
                  onClick={() => {
                    if (!away.plan) return;
                    submit({
                      action: 'start-away',
                      revision: away.plan.revision,
                      hours,
                      maxWakes,
                    });
                  }}
                >
                  <PlayGlyph /> Start handoff
                </Button>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
