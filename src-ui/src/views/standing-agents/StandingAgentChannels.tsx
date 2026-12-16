import type { StandingAgentRecord } from '@kontourai/station-contracts/standing-agents';
import {
  type ApiRequestScope,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { Button } from '../../components/Button';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  useStandingAgentDetails,
  useStandingAgentMutation,
} from './useStandingAgents';

export function StandingAgentChannels({
  agent,
  scope,
}: {
  agent: StandingAgentRecord;
  scope: ApiRequestScope;
}) {
  const available = agent.home.started && agent.host.kind === 'local';
  const query = useStandingAgentDetails(scope, agent.id, 'channels', available);
  const mutation = useStandingAgentMutation(scope);
  const operatorManaged =
    query.error instanceof StationHttpError && query.error.status === 403;
  const channels = operatorManaged ? undefined : query.data;

  return (
    <section className="content-stack">
      <h2>Reach from</h2>
      {agent.host.kind === 'peer' ? (
        <p>Open the home chat on its Station to manage channels.</p>
      ) : !agent.home.started ? (
        <p>Start the home chat to manage channels.</p>
      ) : null}
      {available && query.isPending ? <SkeletonList /> : null}
      {operatorManaged ? (
        <p>The Station operator manages channels.</p>
      ) : query.isError ? (
        <ErrorState
          title="Channels unavailable"
          description={describeStationFailure(query.error).body}
          variant="compact"
          action={<Button onClick={() => void query.refetch()}>Retry</Button>}
        />
      ) : null}
      {channels?.length === 0 ? (
        <Empty label="Set up a Discord channel for this chat" />
      ) : null}
      {channels?.map(({ id, kind, label, state, bound }) => (
        <div
          className="standing-agent-routine content-stack"
          key={`${kind}:${id}`}
        >
          <strong>{label}</strong>
          <p>
            {state === 'disabled'
              ? 'Disabled'
              : state === 'unauthorized'
                ? 'Access required'
                : bound
                  ? 'Bound'
                  : 'Available'}
          </p>
          <Button
            className="standing-agent-channel-action"
            aria-label={`${bound ? 'Unbind' : 'Bind'} ${label}`}
            disabled={mutation.isPending || (!bound && state !== 'available')}
            onClick={() =>
              mutation.mutate({
                method: bound ? 'DELETE' : 'POST',
                path: `/${encodeURIComponent(agent.id)}/channels`,
                body: { id, kind },
              })
            }
          >
            {bound ? 'Unbind' : 'Bind'}
          </Button>
        </div>
      ))}
      {mutation.error ? (
        <ErrorState
          title="Could not update channel"
          description={describeStationFailure(mutation.error).body}
          variant="compact"
        />
      ) : null}
    </section>
  );
}
