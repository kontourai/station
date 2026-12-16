import type { StandingAgentRecord } from '@kontourai/station-contracts/standing-agents';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { Button } from '../../components/Button';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { runInstant } from '../../utils/runTime';
import { OrbitPatch } from './OrbitPatch';
import { patchVariant } from './OrbitSetup';
import { useOrbitAgenda } from './useStandingAgents';

export function OrbitAgenda({
  scope,
  agents,
  select,
}: {
  scope: ApiRequestScope;
  agents: StandingAgentRecord[];
  select: (agent: StandingAgentRecord) => void;
}) {
  const agenda = useOrbitAgenda(scope);
  if (agenda.isPending) return <SkeletonList />;
  if (agenda.isError)
    return (
      <ErrorState
        variant="compact"
        title="Agenda unavailable"
        action={<Button onClick={() => void agenda.refetch()}>Retry</Button>}
      />
    );
  if (!agenda.data) return <p>Update this Station to see the Orbit agenda.</p>;
  const byId = new Map(agents.map((a) => [a.id, a]));
  return (
    <div className="orbit-agenda content-stack">
      {agenda.data.length ? (
        <p>
          Next run of each active schedule on this Station, in your time zone.
        </p>
      ) : (
        <Empty label="Enable a schedule in Setup to see its next run here." />
      )}
      {agenda.data.map((item) => {
        const agent = byId.get(item.agentId);
        return (
          <Button
            key={item.routineId}
            variant="ghost"
            disabled={!agent}
            onClick={() => agent && select(agent)}
          >
            <time dateTime={item.nextRun}>
              {runInstant(Date.parse(item.nextRun), {
                weekday: true,
                date: true,
                zone: true,
              })}
            </time>
            {agent ? (
              <OrbitPatch
                compact
                name={agent.name}
                variant={patchVariant(agent)}
              />
            ) : null}
            <span>
              <strong>{item.name}</strong>
              <small>{agent?.name ?? 'Reload Orbit to open this agent'}</small>
            </span>
          </Button>
        );
      })}
    </div>
  );
}
