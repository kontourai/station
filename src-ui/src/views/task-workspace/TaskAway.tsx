import type {
  ProjectSupervisionView,
  TaskAwayPlan,
  TaskAwayView,
} from '@kontourai/station-contracts/project-supervision';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { IconButton } from '../../components/IconButton';
import {
  AgentGlyph,
  ArrowRightGlyph,
  ChecklistGlyph,
  ClockGlyph,
  InfoGlyph,
  MessageGlyph,
  PlayGlyph,
  PlusGlyph,
  QuestionGlyph,
  RefreshGlyph,
  SendGlyph,
} from '../../components/icons/Glyph';
import { navigationStore } from '../../contexts/navigation-store';
import { absoluteTime, messageTime } from '../../utils/relativeTime';
import '../../components/detail-layout.css';

export type AwayAction =
  | { action: 'start-away'; revision: string; hours: number; maxWakes: number }
  | { action: 'stop-away' };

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

function OpenWork({
  away,
  report = false,
}: {
  away: TaskAwayView;
  report?: boolean;
}) {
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
      <div className="task-away__links">
        {away.decisions.length > 0 && (
          <DisclosureToggle
            controls={id}
            expanded={open}
            onToggle={() => setOpen(!open)}
          >
            Decisions ({away.decisions.length})
          </DisclosureToggle>
        )}
        <div className="task-away__jump">
          {report && away.questions.length > 0 ? (
            <Button
              variant="ghost"
              tone="link"
              onClick={() => navigationStore.updateParams({ taskView: 'plan' })}
            >
              Answer questions
            </Button>
          ) : !away.questions.length ? (
            <IconButton
              aria-label="Open plan"
              onClick={() => navigationStore.updateParams({ taskView: 'plan' })}
            >
              <ChecklistGlyph />
            </IconButton>
          ) : null}
          <IconButton
            aria-label="Work chats"
            onClick={() =>
              navigationStore.updateParams({ taskView: 'work-chats' })
            }
          >
            <MessageGlyph />
          </IconButton>
        </div>
      </div>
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

export function TaskAway({
  view,
  busy,
  stale,
  submit,
  refresh,
  review,
}: {
  view: ProjectSupervisionView;
  busy: boolean;
  stale: boolean;
  submit: (action: AwayAction) => void;
  refresh: () => void;
  review: boolean;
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
  const heading = (title: string, label: string) => (
    <div className="detail-heading">
      <h4 ref={stepHeading} tabIndex={-1}>
        {title}
      </h4>
      <IconButton aria-label={label} disabled={busy} onClick={refresh}>
        <RefreshGlyph />
      </IconButton>
    </div>
  );
  const canStart = !busy && !stale && !away.blocked && !!away.plan;
  const active = intent?.state === 'active';
  const wakes = view.wakes.filter(
    (wake) => wake.generation === snapshot?.generation,
  );
  const sent = wakes.filter((wake) => wake.state === 'queued').length;
  const changed =
    snapshot && away.plan && snapshot.revision !== away.plan.revision;
  const stopped = intent && (view.serverNow >= intent.policy.stopAt || !active);
  const status = stale
    ? 'Last saved report'
    : stopped
      ? 'Follow-ups ended'
      : changed
        ? 'Handoff changed. Stop and review it again.'
        : (away.blocked ??
          (intent && sent >= intent.policy.maxWakes
            ? 'Follow-up limit reached'
            : away.working
              ? 'Lead working'
              : 'Waiting for progress'));
  return (
    <>
      {report && snapshot && intent && (
        <section aria-label="While you were away" className="task-away">
          {heading('While you were away', 'Refresh report')}
          <div className="task-away__report">
            <div className="task-away__dial">
              <meter
                className="sr-only"
                aria-label="Queued follow-ups"
                min={0}
                value={sent}
                max={intent.policy.maxWakes}
              />
              <svg aria-hidden="true" viewBox="0 0 40 40">
                <circle cx="20" cy="20" r="17" />
                <circle
                  cx="20"
                  cy="20"
                  r="17"
                  pathLength={intent.policy.maxWakes}
                  strokeDasharray={`${sent} ${intent.policy.maxWakes}`}
                  transform="rotate(-90 20 20)"
                />
              </svg>
              <strong aria-hidden="true">
                {sent}/{intent.policy.maxWakes}
              </strong>
            </div>
            <div>
              <strong>{status}</strong>
              <span
                className="detail-meta"
                title={absoluteTime(intent.policy.stopAt)}
              >
                <ClockGlyph /> {stopped ? 'Deadline' : 'Until'}{' '}
                {messageTime(intent.policy.stopAt, view.serverNow)}
              </span>
              <span className="detail-meta">Follow-ups queued</span>
            </div>
          </div>
          {intent.attention && <p>{intent.attention}</p>}
          {away.summary && <p>{away.summary}</p>}
          {changed && <p>Plan changed. Check the latest work.</p>}
          {!away.working && !stopped && <p>No active lead turn confirmed.</p>}
          {away.working && stopped && <p>The lead is still working.</p>}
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
            </div>
          )}
          <OpenWork away={away} report />
          <p className="task-away__note">
            <InfoGlyph />
            <span>
              Verification unconfirmed.{active && ' Stop ends follow-ups only.'}
            </span>
          </p>
          <div className="task-supervision-actions">
            {review && (
              <Button
                onClick={() =>
                  navigationStore.updateParams({ taskView: 'review' })
                }
              >
                Open review
              </Button>
            )}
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
                Stop follow-ups
              </Button>
            ) : null}
          </div>
        </section>
      )}
      {setup && (
        <section aria-label="Finish while I’m away" className="task-away">
          {heading(
            showLimits ? 'Follow-up limits' : 'Finish while I’m away',
            'Refresh plan',
          )}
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
                    Back to report
                  </Button>
                )}
                {away.questions.length ? (
                  <Button
                    variant="primary"
                    onClick={() =>
                      navigationStore.updateParams({ taskView: 'plan' })
                    }
                  >
                    <QuestionGlyph /> Answer questions
                  </Button>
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
              <div className="task-away__limits">
                <ChoiceMenu
                  appearance="action"
                  label="Follow up for"
                  icon={<ClockGlyph />}
                  value={String(hours)}
                  disabled={busy}
                  options={[1, 4, 8, 24].map((n) => ({
                    id: String(n),
                    label: `${n} ${n === 1 ? 'hour' : 'hours'}`,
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
                    label: i ? `${i + 1} messages` : '1 message',
                  }))}
                  onChange={(value) => setMaxWakes(Number(value))}
                />
              </div>
              <p className="task-away__note">
                <InfoGlyph />
                <span>
                  Only coordinator messages are limited. Charges may apply.
                </span>
              </p>
              <div className="task-supervision-actions">
                <Button disabled={busy} onClick={() => setReviewed(undefined)}>
                  Back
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
