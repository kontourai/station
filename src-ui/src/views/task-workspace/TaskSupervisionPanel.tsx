import type { TurnDeliveryInspection } from '@kontourai/station-contracts/orchestration';
import {
  type ProjectSupervisionWake,
  projectSupervisionWakeKey,
} from '@kontourai/station-contracts/project-supervision';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { getTurnDelivery } from '@kontourai/station-sdk/client';
import { hashKey, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { navigationStore } from '../../contexts/navigation-store';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { openNewChatDraft } from '../../lib/newChatIntent';
import { COORDINATOR_PRODUCT_NAME } from '../../lib/productNames';
import { errorText } from '../../utils/errorText';
import { plural } from '../../utils/plural';
import { absoluteTime } from '../../utils/relativeTime';
import { TaskAway } from './TaskAway';
import { supervisionKey, useTaskSupervision } from './useTaskSupervision';
import '../../components/detail-layout.css';
import './TaskSupervisionPanel.css';

const wakeDeliveryMessage: Record<TurnDeliveryInspection['outcome'], string> = {
  started: 'The coordinator started this turn.',
  queued: 'This follow-up is queued for the coordinator.',
  received: 'Station received the follow-up. The turn has not started.',
  'not-received': 'No delivery record is visible for this follow-up.',
  expired: 'The delivery record has expired.',
  indeterminate: 'Station cannot confirm whether the turn started.',
  unknown: 'This Station cannot verify delivery in the original conversation.',
};

function WakeDelivery({
  wake,
  authority,
}: {
  wake: ProjectSupervisionWake;
  authority: ApiRequestScope;
}) {
  const delivery = useQuery({
    queryKey: [
      'supervision-wake-delivery',
      authority.apiBase,
      authority.authorityKey,
      wake.conversationId,
      wake.id,
    ],
    enabled: false,
    retry: false,
    queryFn: ({ signal }) =>
      getTurnDelivery(
        authority.apiBase,
        wake.conversationId,
        projectSupervisionWakeKey(wake.id),
        { requestScope: authority, signal },
      ),
  });
  return (
    <fieldset>
      <legend>Follow-up at {absoluteTime(wake.createdAt)}</legend>
      {!delivery.data && <p>{wake.reason ?? 'Outcome uncertain'}</p>}
      <div className="task-supervision-actions">
        <Button
          disabled={delivery.isFetching}
          onClick={() => void delivery.refetch()}
        >
          Check original delivery
        </Button>
        <Button
          onClick={() =>
            navigationStore.navigate('/', {
              chat: wake.conversationId,
              dock: 'open',
            })
          }
        >
          Open original chat
        </Button>
      </div>
      {delivery.isError ? (
        <p role="alert">
          Station could not read the original delivery. You can check again.
        </p>
      ) : (
        delivery.data && (
          <p role="status">{wakeDeliveryMessage[delivery.data.outcome]}</p>
        )
      )}
    </fieldset>
  );
}

const activityLabels = {
  pending: 'Awaiting confirmation',
  queued: 'Queued for coordinator',
  attention: 'Needs attention',
};

export function TaskSupervisionPanel(props: {
  projectSlug: string;
  taskId: string;
  taskCreatedAt: string;
  projectId: string;
  authority: ApiRequestScope;
}) {
  const flags = useSurfaceVisibilityFlags();
  // Supervision wakes the person's coordinator, so it needs both previews.
  return flags.has('project-supervision') &&
    flags.has('coordinator-session') ? (
    <SupervisionControls
      key={hashKey(
        supervisionKey(
          props.authority,
          props.projectId,
          props.taskId,
          props.taskCreatedAt,
        ),
      )}
      {...props}
    />
  ) : null;
}
function SupervisionControls({
  projectSlug,
  taskId,
  taskCreatedAt,
  projectId,
  authority,
}: {
  projectSlug: string;
  taskId: string;
  taskCreatedAt: string;
  projectId: string;
  authority: ApiRequestScope;
}) {
  const [maxWakes, setMaxWakes] = useState(3);
  const [chatUnavailable, setChatUnavailable] = useState(false);
  const id = useId();
  const [showCheckpoints, setShowCheckpoints] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const { query, mutate } = useTaskSupervision(
    authority,
    projectId,
    taskId,
    taskCreatedAt,
    maxWakes,
  );
  const view = query.isError ? undefined : query.data;
  const intent = view?.intent;
  const generation = intent?.away?.generation ?? intent?.generation;
  const showHandoff =
    view?.away && (!intent || intent.away || intent.state === 'cancelled');
  const latestAttention = view?.wakes.find(
    (wake) => wake.state === 'attention' && wake.generation === generation,
  );
  return (
    <section
      aria-label="Project supervision"
      className="task-supervision-panel task-workspace__section detail-controls"
    >
      {!showHandoff && (
        <>
          <div className="detail-heading">
            <h3>Project supervision</h3>
          </div>
          <p>Ask the coordinator to follow up as the Task progresses.</p>
        </>
      )}
      {query.isLoading && <SkeletonBlock />}
      {query.isError && (
        <ErrorState
          variant="compact"
          title={errorText(query.error)}
          action={
            <Button onClick={() => void query.refetch()}>
              Reload supervision
            </Button>
          }
        />
      )}
      {view && (
        <TaskAway
          view={view}
          busy={mutate.isPending}
          stale={query.isPaused}
          submit={mutate.mutate}
        />
      )}
      {view?.away?.blocked && !view.away.plan && (
        <Button
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Reload plan
        </Button>
      )}
      {view && !intent && (
        <>
          {!view.away && (
            <Empty
              variant="compact"
              label="Supervision is off"
              description="Supervision grants no setup or publication permission."
            />
          )}
          {!view.coordinatorConversationId && (
            <div>
              <p>
                Choose a chat as {COORDINATOR_PRODUCT_NAME} before enabling
                supervision. In the chat’s More menu, select Make this{' '}
                {COORDINATOR_PRODUCT_NAME}.
              </p>
              <div className="task-supervision-actions">
                <Button
                  onClick={() =>
                    navigationStore.updateParams({ taskView: 'work-chats' })
                  }
                >
                  Open work chats
                </Button>
                <Button
                  onClick={async () => {
                    const opened = await openNewChatDraft(
                      { selection: { context: projectSlug } },
                      () =>
                        showChatPageOrDock(() =>
                          navigationStore.setDockState(true),
                        ),
                    );
                    setChatUnavailable(!opened);
                  }}
                >
                  Start a project chat
                </Button>
              </div>
              {chatUnavailable && (
                <p role="alert">Could not open the chat composer. Try again.</p>
              )}
            </div>
          )}
          {view.away && (
            <DisclosureToggle
              expanded={showCheckpoints}
              onToggle={() => setShowCheckpoints(!showCheckpoints)}
              controls={`${id}-checkpoints`}
            >
              Follow plan changes
            </DisclosureToggle>
          )}
          {(!view.away || showCheckpoints) && (
            <div
              className="task-supervision-panel__details"
              id={`${id}-checkpoints`}
            >
              <p>
                The coordinator follows the latest plan. Each follow-up can
                spend credits.
              </p>
              <label htmlFor={id}>Maximum follow-ups</label>
              <input
                id={id}
                type="number"
                min={1}
                max={12}
                value={maxWakes}
                onChange={(event) => setMaxWakes(Number(event.target.value))}
              />
              <p>
                Stops after one day, completion, cancellation or two follow-ups
                without new progress.
              </p>
              <Button
                variant="primary"
                disabled={
                  mutate.isPending ||
                  !view.coordinatorConversationId ||
                  !Number.isInteger(maxWakes) ||
                  maxWakes < 1 ||
                  maxWakes > 12
                }
                onClick={() => mutate.mutate('active')}
              >
                Enable supervision
              </Button>
            </div>
          )}
        </>
      )}
      {intent && (
        <>
          {!intent.away && (
            <dl>
              <dt>State</dt>
              <dd>{intent.state}</dd>
              <dt>Observed wait</dt>
              <dd>{intent.observation?.wait ?? 'unknown'}</dd>
              <dt>Reason</dt>
              <dd>{intent.observation?.reason ?? 'No observation yet'}</dd>
              <dt>Next eligible action</dt>
              <dd>
                {intent.observation?.nextEligibleAt
                  ? absoluteTime(intent.observation.nextEligibleAt)
                  : 'No eligible action observed'}
              </dd>
              <dt>Last substantive checkpoint</dt>
              <dd>{intent.observation?.checkpointRevision || 'unknown'}</dd>
              {intent.attention && (
                <>
                  <dt>Last supervision observation</dt>
                  <dd>{intent.attention}</dd>
                </>
              )}
            </dl>
          )}
          {latestAttention && (
            <WakeDelivery
              key={latestAttention.id}
              wake={latestAttention}
              authority={authority}
            />
          )}
          {!intent.away &&
            (intent.state === 'active' ? (
              <Button
                disabled={mutate.isPending}
                onClick={() => mutate.mutate('paused')}
              >
                Pause supervision
              </Button>
            ) : (
              <Button
                disabled={mutate.isPending}
                onClick={() => mutate.mutate('active')}
              >
                Resume supervision
              </Button>
            ))}
          {!intent.away && intent.state !== 'cancelled' && (
            <Button
              disabled={mutate.isPending}
              onClick={() => mutate.mutate('cancelled')}
            >
              Stop supervision
            </Button>
          )}
          <DisclosureToggle
            expanded={showHistory}
            onToggle={() => setShowHistory(!showHistory)}
            controls={`${id}-history`}
          >
            Limits and activity
          </DisclosureToggle>
          {showHistory && (
            <div
              id={`${id}-history`}
              className="task-supervision-panel__details"
            >
              <p>
                Up to {plural(intent.policy.maxWakes, 'follow-up')} · Deadline{' '}
                {absoluteTime(intent.policy.stopAt)}
              </p>
              <ul>
                {view?.wakes.map((wake) => (
                  <li key={wake.id}>
                    {wake.generation !== generation && 'Earlier · '}
                    {activityLabels[wake.state]}
                    {wake.reason ? `: ${wake.reason}` : ''}
                    {wake.state === 'attention' &&
                      wake.id !== latestAttention?.id && (
                        <WakeDelivery wake={wake} authority={authority} />
                      )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {mutate.isError && (
        <ErrorState
          variant="compact"
          title={errorText(mutate.error)}
          action={
            <Button onClick={() => void query.refetch()}>
              Check supervision outcome
            </Button>
          }
        />
      )}
    </section>
  );
}
