import { type ApiRequestScope, useAgentsQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import { approvalModeLabel } from '../../utils/approvalMode';
import { agentRunnability } from '../agent-runnability';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { StatusSummary } from '../StatusSummary';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { RoomAvatar } from './RoomAvatar';
import './RoomAgentProfile.css';

interface Profile {
  scope: ApiRequestScope;
  projectSlug: string;
  agentId: string;
  requestedBy?: string;
  startedBy?: string;
}

export function RoomAgentProfile({
  name,
  ...profile
}: Profile & { name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        className="room-agent-profile-trigger"
        aria-label={`View profile for ${name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <RoomAvatar name={name} agent />
      </Button>
      {open && (
        <Dialog
          title="Agent profile"
          size="sm"
          closeLabel="Close agent profile"
          onClose={() => setOpen(false)}
        >
          <ProfileDetails {...profile} />
        </Dialog>
      )}
    </>
  );
}

function ProfileDetails({
  scope,
  projectSlug,
  agentId,
  requestedBy,
  startedBy,
}: Profile) {
  // Recheck the room reader's access on every open. A cached row can
  // outlive membership, even on the same Station.
  const catalog = useAgentsQuery({
    readTarget: { targetApiBase: scope.apiBase, requestScope: scope },
    refetchOnMount: 'always',
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  if (catalog.isFetching || (catalog.isPending && !catalog.isPaused))
    return <SkeletonBlock label="Loading agent profile" />;
  if (
    catalog.isError ||
    catalog.isPaused ||
    !catalog.isFetchedAfterMount ||
    catalog.catalogState === 'reconciling'
  )
    return (
      <ErrorState
        variant="compact"
        title={
          catalog.catalogState === 'reconciling'
            ? 'Agents are updating'
            : "Couldn't load agent profile"
        }
        onRetry={() => void catalog.refetch()}
      />
    );

  const agent = catalog.data?.find((entry) => entry.slug === agentId);
  if (!agent || (agent.project !== undefined && agent.project !== projectSlug))
    return <Empty variant="compact" label="Agent profile unavailable" />;

  const readiness = agentRunnability(agent);
  const engine = agent.engineDisplayName ?? agent.engineId;
  return (
    <div className="content-stack room-agent-profile">
      <StatusSummary
        title={agent.name}
        checkedAt={catalog.dataUpdatedAt}
        badge={
          !readiness.runnable
            ? { label: 'Unavailable', tone: 'caution' }
            : agent.available === true
              ? { label: 'Available', tone: 'positive' }
              : { label: 'Availability unknown', tone: 'neutral' }
        }
      />
      {agent.description && <p>{agent.description}</p>}
      <dl>
        <dt>Agent ID</dt>
        <dd>{agent.slug}</dd>
        {agent.project && (
          <>
            <dt>Owning Project</dt>
            <dd>{agent.project}</dd>
            <dt>Maintainer</dt>
            <dd>Unknown</dd>
            <dt>Project contacts</dt>
            <dd>Owners and Admins</dd>
          </>
        )}
        {requestedBy && (
          <>
            <dt>Requested by</dt>
            <dd>{requestedBy}</dd>
          </>
        )}
        {startedBy && (
          <>
            <dt>Started by</dt>
            <dd>{startedBy}</dd>
          </>
        )}
        {engine && (
          <>
            <dt>Default engine</dt>
            <dd>{engine}</dd>
          </>
        )}
        {agent.execution?.approvalMode &&
          agent.execution.approvalMode !== 'connection-default' && (
            <>
              <dt>Approval default</dt>
              <dd>{approvalModeLabel(agent.execution.approvalMode)}</dd>
            </>
          )}
        {agent.maxSteps != null && (
          <>
            <dt>Step limit per turn</dt>
            <dd>{agent.maxSteps}</dd>
          </>
        )}
      </dl>
    </div>
  );
}
