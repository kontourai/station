import { type ApiRequestScope, useAgentsQuery } from '@kontourai/station-sdk';
import { useProjectAccess } from '@kontourai/station-sdk/project-access';
import { approvalModeLabel } from '../../utils/approvalMode';
import { agentRunnability } from '../agent-runnability';
import { Button } from '../Button';
import { ROLE_NAMES } from '../people/projectRoles';
import { StatusSummary } from '../StatusSummary';
import { Empty, ErrorState, SkeletonBlock } from '../state';

const setupHelp = {
  'model-connection': 'Check the provider settings.',
  'engine-disabled': 'Check whether the engine is enabled.',
  'cli-missing': 'Check the engine installation.',
  'connection-broken': 'Check the engine connection.',
  'agent-configuration': 'Check the agent configuration.',
  policy: 'Check the policy for starting this agent.',
  unknown: undefined,
  none: undefined,
};
export interface Profile {
  scope: ApiRequestScope;
  projectSlug: string;
  agentId: string;
  requestedBy?: string;
  startedBy?: string;
  onViewWork?(): void;
}

function SetupContacts({
  scope,
  projectSlug,
}: Pick<Profile, 'scope' | 'projectSlug'>) {
  const { query } = useProjectAccess(projectSlug, scope);
  const contacts =
    query.isSuccess &&
    query.isFetchedAfterMount &&
    !query.isFetching &&
    !query.isPaused
      ? query.data.members.filter(
          ({ principal, role, status }) =>
            principal.kind === 'human' &&
            status === 'active' &&
            (role === 'owner' || role === 'admin'),
        )
      : [];
  return (
    <>
      <dt>Setup help</dt>
      <dd>
        {contacts.length
          ? contacts.map(({ principal, role }) => (
              <div key={principal.id}>
                {principal.display} · {ROLE_NAMES[role]}
              </div>
            ))
          : 'Owners and Admins'}
      </dd>
    </>
  );
}

export default function ProfileDetails({
  scope,
  projectSlug,
  agentId,
  requestedBy,
  startedBy,
  onViewWork,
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
  const help =
    !readiness.runnable &&
    agent.unavailableFix &&
    setupHelp[agent.unavailableFix.kind];
  const audience = agent.audience;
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
      {help && <p>{help}</p>}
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
            <SetupContacts scope={scope} projectSlug={projectSlug} />
            {audience && (
              <>
                <dt>Agent access</dt>
                <dd>
                  {audience.kind === 'operator'
                    ? 'Operator only'
                    : audience.kind === 'project-roles'
                      ? audience.roles
                          .map((role) => ROLE_NAMES[role])
                          .join(', ')
                      : `Project permission · ${audience.permission}`}
                </dd>
              </>
            )}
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
      <p>
        Availability reflects setup. Runner activity, funding and spending
        limits are unknown.
      </p>
      <Button variant="ghost" onClick={() => void catalog.refetch()}>
        Refresh profile
      </Button>
      {onViewWork && <Button onClick={onViewWork}>View work</Button>}
    </div>
  );
}
