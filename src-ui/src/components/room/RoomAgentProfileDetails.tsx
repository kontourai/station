import { agentHoldMessage } from '@kontourai/station-contracts/agent-stewardship';
import { type ApiRequestScope, useAgentsQuery } from '@kontourai/station-sdk';
import { useProjectAccess } from '@kontourai/station-sdk/project-access';
import { useState } from 'react';
import { approvalModeLabel } from '../../utils/approvalMode';
import { waitLabel } from '../../utils/readiness-wait';
import { ActionRow } from '../ActionRow';
import { agentRunnability } from '../agent-runnability';
import { Button } from '../Button';
import { IconButton } from '../IconButton';
import { RefreshGlyph } from '../icons/Glyph';
import { ROLE_NAMES } from '../people/projectRoles';
import { StatusSummary } from '../StatusSummary';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import { AgentStewardshipControls } from './AgentStewardshipControls';
import { useAgentStewardship } from './useAgentStewardship';

type AgentRow = NonNullable<ReturnType<typeof useAgentsQuery>['data']>[number];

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
  /** Opens an unsent private chat. Offered only when the Station allows it. */
  onMessage?(): void;
  /** Opens this Task's invitation with the Agent chosen. */
  onInvite?(): void;
  /** Addresses this Task's next request to the Agent. */
  onAssign?(): void;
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
  onMessage,
  onInvite,
  onAssign,
}: Profile) {
  const [notice, setNotice] = useState('');
  const [settling, setSettling] = useState(false);
  const steward = useAgentStewardship(scope, projectSlug);
  // Recheck the room reader's access on every open. A cached row can
  // outlive membership, even on the same Station.
  const catalog = useAgentsQuery({
    readTarget: { targetApiBase: scope.apiBase, requestScope: scope },
    refetchOnMount: 'always',
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  if (
    (catalog.isFetching && !settling) ||
    (catalog.isPending && !catalog.isPaused)
  )
    return <SkeletonBlock label="Loading agent profile" />;
  // A failed refresh keeps the last rows. Access may be why it failed.
  const rows = steward.query.isSuccess ? steward.query.data : undefined;
  const row = rows?.find(({ stewardship }) => stewardship.agentId === agentId);
  const view = row?.stewardship;
  // A signed-in Device may read its Projects' Agents but not the catalog.
  const unlisted = catalog.isError && row;
  if (
    (catalog.isError && !unlisted) ||
    catalog.isPaused ||
    (!unlisted && !catalog.isFetchedAfterMount) ||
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

  const agent:
    | (Partial<AgentRow> & Pick<AgentRow, 'slug' | 'name'>)
    | undefined = unlisted
    ? {
        slug: agentId as AgentRow['slug'],
        name: row.name,
        description: row.description,
        project: projectSlug,
      }
    : catalog.data?.find((entry) => entry.slug === agentId);
  if (!agent || (agent.project !== undefined && agent.project !== projectSlug))
    return <Empty variant="compact" label="Agent profile unavailable" />;

  const readiness = agentRunnability(agent);
  const wait = waitLabel(agent);
  const hold = agentHoldMessage(view);
  const help =
    !hold &&
    !readiness.runnable &&
    agent.unavailableFix &&
    setupHelp[agent.unavailableFix.kind];
  const audience = agent.audience;
  const engine = agent.engineDisplayName ?? agent.engineId;
  const maintainer = !view?.maintainerLeftAt && view?.maintainer?.display;

  /**
   * After a maintainer change: a hold also decides availability, so read both.
   * The dialog stays up meanwhile, because it is showing what just happened.
   */
  async function settle() {
    setSettling(true);
    try {
      await Promise.all([steward.query.refetch(), catalog.refetch()]);
    } finally {
      setSettling(false);
    }
  }

  /** Access can end while this is open, so every action reads it again. */
  async function afterRecheck(action: () => void) {
    setNotice('');
    const [listed, stewarded] = await Promise.all([
      catalog.refetch(),
      steward.supported ? steward.query.refetch() : undefined,
    ]);
    const current = listed.data?.agents.find((entry) => entry.slug === agentId);
    const held = agentHoldMessage(
      stewarded?.data?.find((entry) => entry.stewardship.agentId === agentId)
        ?.stewardship,
    );
    if (
      !listed.isSuccess ||
      stewarded?.isError ||
      !current ||
      current.project !== projectSlug ||
      !agentRunnability(current).runnable ||
      held
    ) {
      setNotice(held ?? 'This agent can’t take work now.');
      return;
    }
    action();
  }
  const work = !hold && readiness.runnable && !unlisted;
  const actions = [
    onViewWork && { key: 'work', label: 'View work', run: onViewWork },
    work &&
      onAssign && {
        key: 'assign',
        label: 'Assign work',
        run: () => void afterRecheck(onAssign),
      },
    work &&
      onInvite && {
        key: 'invite',
        label: 'Invite to this Task',
        run: () => void afterRecheck(onInvite),
      },
    onMessage &&
      view?.canMessage &&
      work && {
        key: 'message',
        label: 'Message privately',
        run: () => void afterRecheck(onMessage),
      },
  ].filter((action) => !!action);
  const [first, second, ...rest] = actions;
  return (
    <div className="content-stack room-agent-profile">
      <StatusSummary
        title={agent.name}
        checkedAt={catalog.dataUpdatedAt}
        badge={
          hold
            ? {
                label: view?.maintainerLeftAt
                  ? 'Needs a maintainer'
                  : 'Suspended',
                tone: 'caution',
              }
            : !readiness.runnable
              ? { label: 'Unavailable', tone: 'caution' }
              : agent.available === true
                ? { label: 'Available', tone: 'positive' }
                : { label: wait ?? 'Availability unknown', tone: 'neutral' }
        }
      />
      {notice && <p role="status">{notice}</p>}
      {hold && <p>{hold}</p>}
      {help && <p>{help}</p>}
      {agent.description && <p>{agent.description}</p>}
      {first && (
        <ActionRow
          primary={
            <Button variant="primary" onClick={first.run}>
              {first.label}
            </Button>
          }
          secondary={
            second && <Button onClick={second.run}>{second.label}</Button>
          }
          overflowLabel="More agent actions"
          overflow={rest.map(({ key, label, run }) => ({
            key,
            label,
            onSelect: run,
          }))}
        />
      )}
      <dl>
        <dt>Agent ID</dt>
        <dd>{agent.slug}</dd>
        {agent.project && (
          <>
            <dt>Owning Project</dt>
            <dd>{agent.project}</dd>
            <dt>Maintainer</dt>
            <dd>
              {maintainer ||
                (view
                  ? 'Nobody yet'
                  : steward.pending
                    ? 'Checking…'
                    : 'Unknown')}
            </dd>
            {maintainer && (
              <>
                <dt>Escalates to</dt>
                <dd>{maintainer}, then Project owners and admins</dd>
              </>
            )}
            {view?.activity && readiness.runnable && !hold && (
              <>
                <dt>Activity</dt>
                <dd>{view.activity === 'working' ? 'Working now' : 'Idle'}</dd>
              </>
            )}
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
            <dt>Runs on</dt>
            <dd>This Station</dd>
            <dt>Paid by</dt>
            <dd>This Station’s accounts</dd>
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
      {view && steward.identity && (
        <AgentStewardshipControls
          client={steward.client}
          projectSlug={projectSlug}
          identity={steward.identity}
          name={agent.name}
          view={view}
          refresh={settle}
        />
      )}
      <div className="room-agent-profile__footer">
        <p>
          Availability reflects setup. Station sets no spending limit for this
          agent.
        </p>
        <IconButton
          className="room-agent-profile__refresh"
          aria-label="Refresh profile"
          onClick={() => {
            setNotice('');
            void catalog.refetch();
            void steward.refresh();
          }}
        >
          <RefreshGlyph />
        </IconButton>
      </div>
    </div>
  );
}
