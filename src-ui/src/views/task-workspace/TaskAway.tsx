import type {
  ProjectSupervisionView,
  TaskAwayPlan,
  TaskAwayView,
} from '@kontourai/station-contracts/project-supervision';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { navigationStore } from '../../contexts/navigation-store';
import { absoluteTime } from '../../utils/relativeTime';

export type AwayAction =
  | { action: 'start-away'; revision: string; hours: number; maxWakes: number }
  | { action: 'stop-away' };

function ReviewedPlan({ plan }: { plan: TaskAwayPlan }) {
  return (
    <>
      <p>Lead chat · {plan.lead}</p>
      <p>Coordinator · {plan.coordinator}</p>
      <strong>{plan.goal || 'Goal missing'}</strong>
      {plan.requirements.length > 0 && (
        <>
          <span>Done when</span>
          <ul>
            {plan.requirements.map((text, index) => (
              <li key={`${index}:${text}`}>{text}</li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function OpenWork({ away }: { away: TaskAwayView }) {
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
        <details>
          <summary>Standing decisions ({away.decisions.length})</summary>
          <ul>
            {away.decisions.map((text, index) => (
              <li key={`${index}:${text}`}>{text}</li>
            ))}
          </ul>
        </details>
      )}
      <div className="task-supervision-actions">
        <Button
          onClick={() => navigationStore.updateParams({ taskView: 'plan' })}
        >
          {away.questions.length ? 'Answer in Plan' : 'Open plan'}
        </Button>
        <Button
          onClick={() =>
            navigationStore.updateParams({ taskView: 'work-chats' })
          }
        >
          Review work chats
        </Button>
      </div>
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
  const [hours, setHours] = useState(4);
  const [maxWakes, setMaxWakes] = useState(3);
  const { away, intent } = view;
  if (!away) return null;
  const snapshot = intent?.away;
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
            : 'Watching for progress'));
  return (
    <>
      {snapshot && intent && (
        <fieldset>
          <legend>While you were away</legend>
          <strong>{status}</strong>
          <p>
            {sent} of {intent.policy.maxWakes} follow-ups queued · Deadline{' '}
            {absoluteTime(intent.policy.stopAt)}
          </p>
          <p>
            {away.working
              ? 'The lead is still working.'
              : 'No active lead turn confirmed.'}
          </p>
          {intent.observation && (
            <p>Last check · {intent.observation.reason}</p>
          )}
          {intent.attention && <p>{intent.attention}</p>}
          {away.summary && <p>Task summary · {away.summary}</p>}
          <details>
            <summary>Handed off {absoluteTime(snapshot.startedAt)}</summary>
            <ReviewedPlan plan={snapshot} />
          </details>
          {changed && (
            <p>
              The saved handoff no longer matches this Task. Recheck the plan
              and evidence.
            </p>
          )}
          <p>
            Verification unconfirmed. Check results against the current changes.
          </p>
          <OpenWork away={away} />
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
            <Button disabled={busy} onClick={refresh}>
              Refresh report
            </Button>
            {active && (
              <Button
                disabled={busy}
                onClick={() => submit({ action: 'stop-away' })}
              >
                Stop follow-ups
              </Button>
            )}
          </div>
          {active && <p>Stopping leaves running work in its chat.</p>}
        </fieldset>
      )}
      {(!intent || intent.state === 'cancelled') && (
        <fieldset>
          <legend>Finish while I’m away</legend>
          {away.plan && <ReviewedPlan plan={away.plan} />}
          {away.blocked && <p>{away.blocked}</p>}
          <OpenWork away={away} />
          <label>
            Follow up for
            <select
              value={hours}
              onChange={(event) => setHours(Number(event.target.value))}
            >
              {[1, 4, 8, 24].map((value) => (
                <option key={value} value={value}>
                  {value} {value === 1 ? 'hour' : 'hours'}
                </option>
              ))}
            </select>
          </label>
          <label>
            Maximum follow-ups
            <select
              value={maxWakes}
              onChange={(event) => setMaxWakes(Number(event.target.value))}
            >
              {Array.from({ length: 12 }, (_, index) => index + 1).map(
                (value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ),
              )}
            </select>
          </label>
          <p>
            Each follow-up can spend credits under existing permissions. Limits
            apply to coordinator messages only. Running work may continue.
          </p>
          <div className="task-supervision-actions">
            <Button disabled={busy} onClick={refresh}>
              Refresh plan
            </Button>
            <Button
              variant="primary"
              disabled={busy || stale || !!away.blocked || !away.plan}
              onClick={() =>
                away.plan &&
                submit({
                  action: 'start-away',
                  revision: away.plan.revision,
                  hours,
                  maxWakes,
                })
              }
            >
              Start handoff
            </Button>
          </div>
        </fieldset>
      )}
    </>
  );
}
