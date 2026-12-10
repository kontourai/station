import {
  type StandingAgentInventoryRead,
  useFeaturePreviewsQuery,
  useStandingAgentInventory,
  useStationReadScope,
  useWorkLanes,
  WORK_LANE_LABELS,
  type WorkLaneId,
  type WorkLaneThread,
} from '@kontourai/station-sdk';
import { useId, useState } from 'react';
import './ops-cockpit.css';

const STANDING_MESSAGES = {
  loading: 'Loading Standing Agents…',
  'preview-off': 'Enable Standing Agents in Feature previews.',
  unauthorized: 'Standing Agents access is unavailable.',
  unavailable: 'Standing Agents are unavailable on this Station.',
};

function StandingAgents() {
  const [expanded, setExpanded] = useState(true);
  const id = useId();
  const inventory = useStandingAgentInventory();
  return (
    <section aria-label="Standing Agents">
      <button
        type="button"
        className="ops-cockpit-disclosure"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
      >
        Standing Agents <span aria-hidden="true">{expanded ? '−' : '+'}</span>
      </button>
      <div id={id} hidden={!expanded}>
        <StandingAgentList inventory={inventory} />
      </div>
    </section>
  );
}

function StandingAgentList({
  inventory,
}: {
  inventory: StandingAgentInventoryRead | { state: 'loading' };
}) {
  if (!('agents' in inventory))
    return <p role="status">{STANDING_MESSAGES[inventory.state]}</p>;
  return (
    <>
      {inventory.state === 'last-known' && (
        <p role="status">Last known Standing Agents</p>
      )}
      {inventory.agents.length === 0 ? (
        <p>No Standing Agents yet.</p>
      ) : (
        <ul className="ops-cockpit-agents">
          {inventory.agents.map((agent) => (
            <li key={agent.id}>
              <span className="ops-cockpit-avatar" aria-hidden="true">
                {Array.from(agent.name)[0]?.toLocaleUpperCase()}
              </span>
              <span>{agent.name}</span>
              <span className="ops-cockpit-pill">
                {agent.homeStarted ? 'Home chat started' : 'Home chat ready'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Thread({ thread }: { thread: WorkLaneThread }) {
  const { repository, station, engine, diffStat } = thread;
  return (
    <li>
      <strong>{thread.title}</strong>
      <span>{thread.status}</span>
      <div className="ops-cockpit-metadata">
        {repository && <span className="ops-cockpit-pill">{repository}</span>}
        {station && <span className="ops-cockpit-pill">{station.label}</span>}
        {diffStat && (
          <time
            className="ops-cockpit-pill"
            dateTime={diffStat.observedAt}
            title={`Diff observed ${new Date(diffStat.observedAt).toLocaleString()}`}
          >
            +{diffStat.insertions} −{diffStat.deletions}
          </time>
        )}
        {engine && <span className="ops-cockpit-pill">{engine.label}</span>}
      </div>
    </li>
  );
}

const laneIds = Object.keys(WORK_LANE_LABELS) as WorkLaneId[];

function Operations() {
  const work = useWorkLanes();
  return (
    <div className="ops-cockpit">
      <StandingAgents />
      <section aria-label="Work lanes">
        {work.state === 'loading' && <p role="status">Loading work…</p>}
        {work.state === 'unavailable' && (
          <p role="status">Work lanes are unavailable on this Station.</p>
        )}
        {'lanes' in work && (
          <>
            {work.state === 'last-known' && (
              <p role="status">
                Last known work ·{' '}
                <time dateTime={new Date(work.observedAt).toISOString()}>
                  {new Date(work.observedAt).toLocaleTimeString([], {
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </time>
              </p>
            )}
            {laneIds.map((lane) => (
              <section key={lane} aria-label={WORK_LANE_LABELS[lane]}>
                <h3>
                  {WORK_LANE_LABELS[lane]}
                  {` · ${work.lanes[lane].length}`}
                </h3>
                {lane === 'settled' && !work.settlementAvailable && (
                  <p>Personal settlement is unavailable.</p>
                )}
                {work.lanes[lane].length > 0 && (
                  <ul className="ops-cockpit-threads">
                    {work.lanes[lane].map((thread) => (
                      <Thread key={thread.id} thread={thread} />
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </>
        )}
      </section>
    </div>
  );
}

function OpsCockpit() {
  const scope = useStationReadScope();
  const previews = useFeaturePreviewsQuery(
    scope?.apiBase,
    {
      enabled: !!scope,
      retry: false,
      refetchInterval: 30_000,
      refetchOnMount: 'always',
    },
    scope,
  );
  if (!scope || previews.isError)
    return <p role="status">Ops Cockpit is unavailable on this Station.</p>;
  if (!previews.isFetchedAfterMount || !previews.data)
    return <p role="status">Checking Feature previews…</p>;
  if (
    !previews.data.some(({ id, enabled }) => id === 'ops-cockpit' && enabled)
  ) {
    return (
      <p role="status">
        Enable Ops Cockpit in Settings → Advanced → Feature previews.
      </p>
    );
  }
  return (
    <Operations key={JSON.stringify([scope.apiBase, scope.authorityKey])} />
  );
}

export const components = { 'ops-cockpit-work': OpsCockpit };
export default OpsCockpit;
