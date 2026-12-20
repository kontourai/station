import type { StandingAgentRecord } from '@kontourai/station-contracts/standing-agents';
import {
  type ApiRequestScope,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { useId } from 'react';
import { Button } from '../../components/Button';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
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
  const audience = useId();
  const available = agent.home.started && agent.host.kind === 'local';
  const query = useStandingAgentDetails(scope, agent.id, 'channels', available);
  const mutation = useStandingAgentMutation(scope);
  const operatorManaged =
    query.error instanceof StationHttpError && query.error.status === 403;
  const channels = available && !query.isError ? query.data : undefined;

  return (
    <PageSection
      title="Reach from"
      className="page-section--embedded"
      region
      description={
        channels?.length ? (
          <span id={audience}>
            Everyone in the channel sees replies. They may include home chat
            history and agent notes.
          </span>
        ) : null
      }
    >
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
        <PageRow
          key={`${kind}:${id}`}
          className="page-row--control-inline"
          label={label}
          statusPlacement="label"
          status={
            state === 'disabled' ? (
              <StatusChip tone="neutral">Disabled</StatusChip>
            ) : state === 'unauthorized' ? (
              <StatusChip tone="caution">Access required</StatusChip>
            ) : bound ? (
              <StatusChip tone="positive">Bound</StatusChip>
            ) : (
              <StatusChip tone="neutral">Available</StatusChip>
            )
          }
          control={
            <Button
              aria-label={`${bound ? 'Unbind' : 'Bind'} ${label}`}
              aria-describedby={bound ? undefined : audience}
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
          }
        />
      ))}
      {mutation.error ? (
        <ErrorState
          title="Could not update channel"
          description={describeStationFailure(mutation.error).body}
          variant="compact"
        />
      ) : null}
    </PageSection>
  );
}
