import type { TurnDeliveryInspection } from '@kontourai/station-contracts/orchestration';
import type {
  ProjectSupervisionIntent,
  ProjectSupervisionView,
} from '@kontourai/station-contracts/project-supervision';
import {
  type ProjectSupervisionWake,
  projectSupervisionWakeKey,
} from '@kontourai/station-contracts/project-supervision';
import {
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { getTurnDelivery } from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { absoluteTime } from '../../utils/relativeTime';
import { type AwayAction, TaskAway } from './TaskAway';
import '../../components/detail-layout.css';
import './TaskSupervisionPanel.css';

const wakeDeliveryMessage: Record<TurnDeliveryInspection['outcome'], string> = {
  started: 'The coordinator started this turn.',
  queued: 'This wake is queued for the coordinator.',
  received: 'Station received the wake. The turn has not started.',
  'not-received': 'No delivery record is visible for this wake.',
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
      <legend>Wake at {absoluteTime(wake.createdAt)}</legend>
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
      key={JSON.stringify([
        props.authority.apiBase,
        props.authority.authorityKey,
        props.projectId,
        props.taskId,
        props.taskCreatedAt,
      ])}
      {...props}
      review={flags.has('task-review')}
    />
  ) : null;
}
function SupervisionControls({
  review,
  projectSlug,
  taskId,
  taskCreatedAt,
  projectId,
  authority,
}: {
  review: boolean;
  projectSlug: string;
  taskId: string;
  taskCreatedAt: string;
  projectId: string;
  authority: ApiRequestScope;
}) {
  const client = useQueryClient();
  const key = [
    'project-supervision',
    authority.apiBase,
    authority.authorityKey,
    projectId,
    taskId,
    taskCreatedAt,
  ];
  const path = `${authority.apiBase}/api/tasks/${encodeURIComponent(taskId)}/supervision?taskCreatedAt=${encodeURIComponent(taskCreatedAt)}`;
  const query = useQuery({
    queryKey: key,
    retry: false,
    queryFn: async () => {
      const response = await getJson(`${path}&away=1`, {
        requestScope: authority,
      });
      if (response.status === 404 || response.status === 501)
        throw new Error(
          'Project supervision is unavailable. Enable its Feature Preview or update this Station.',
        );
      return readEnvelopeOrThrow<ProjectSupervisionView>(response);
    },
  });
  const [maxWakes, setMaxWakes] = useState(3);
  const [chatUnavailable, setChatUnavailable] = useState(false);
  const id = useId();
  const [showCheckpoints, setShowCheckpoints] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const mutate = useMutation({
    retry: false,
    mutationFn: async (
      state: ProjectSupervisionIntent['state'] | AwayAction,
    ) => {
      const view = query.data;
      if (typeof state === 'object')
        return readEnvelopeOrThrow(
          await mutateJson(
            path,
            'PUT',
            { requestScope: authority },
            {
              ...state,
              expectedGeneration: view?.intent?.generation ?? 0,
            },
          ),
        );
      if (
        !view?.coordinatorConversationId &&
        !view?.intent?.coordinatorConversationId
      )
        throw new Error(
          'Designate your coordinator before enabling supervision.',
        );
      return readEnvelopeOrThrow(
        await mutateJson(
          path,
          'PUT',
          { requestScope: authority },
          {
            projectId,
            taskCreatedAt,
            expectedGeneration: view?.intent?.generation ?? 0,
            state,
            coordinatorConversationId:
              view?.intent?.coordinatorConversationId ??
              view?.coordinatorConversationId,
            policy: view?.intent?.policy ?? {
              maxWakes,
              maxNoProgressWakes: 2,
              minIntervalMs: 60_000,
              stopAt: (view?.serverNow ?? 0) + 24 * 60 * 60_000,
            },
          },
        ),
      );
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: key });
    },
  });
  const intent = query.data?.intent;
  const showHandoff =
    query.data?.away &&
    (!intent || intent.away || intent.state === 'cancelled');
  const latestAttention = query.data?.wakes.find(
    (wake) =>
      wake.state === 'attention' &&
      wake.generation === (intent?.away?.generation ?? intent?.generation),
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
          <p>
            Wake the coordinator when an actionable Task checkpoint changes.
          </p>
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
      {query.data && (
        <TaskAway
          view={query.data}
          review={review}
          busy={mutate.isPending || query.isFetching}
          stale={query.isError}
          refresh={() => void query.refetch()}
          submit={mutate.mutate}
        />
      )}
      {query.data && !intent && (
        <>
          {!query.data.away && (
            <Empty
              variant="compact"
              label="Supervision is off"
              description="Enabling it can spend model credits. It grants no setup or publication permission."
            />
          )}
          {!query.data.coordinatorConversationId && (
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
          {query.data.away && (
            <DisclosureToggle
              expanded={showCheckpoints}
              onToggle={() => setShowCheckpoints(!showCheckpoints)}
              controls={`${id}-checkpoints`}
            >
              Checkpoint supervision
            </DisclosureToggle>
          )}
          {(!query.data.away || showCheckpoints) && (
            <div
              className="task-supervision-panel__details"
              id={`${id}-checkpoints`}
            >
              <p>
                Follow the current plan as it changes. Each follow-up can spend
                credits under existing permissions.
              </p>
              <label htmlFor={id}>Maximum coordinator wakes</label>
              <input
                id={id}
                type="number"
                min={1}
                max={12}
                value={maxWakes}
                onChange={(event) => setMaxWakes(Number(event.target.value))}
              />
              <p>
                Stops after one day, completion, cancellation or two wakes
                without a new substantive checkpoint.
              </p>
              <Button
                variant="primary"
                disabled={
                  mutate.isPending ||
                  !query.data.coordinatorConversationId ||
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
                Up to {intent.policy.maxWakes} wakes · Ends{' '}
                {absoluteTime(intent.policy.stopAt)}
              </p>
              <ul>
                {query.data?.wakes.map((wake) => (
                  <li key={wake.id}>
                    {wake.state}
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
