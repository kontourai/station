import { SESSION_STATUS_WORDS } from '@kontourai/station-contracts/session-attention';
import {
  canonicalGitHubWorkItemRef,
  type FlowFleetAssignment,
  type ProviderWorkItem,
} from '@kontourai/station-contracts/work-item-provider';
import {
  type ApiRequestScope,
  type PeerCredentialSummary,
  StationHttpError,
  useDelegationOptionsQuery,
  useFlowFleetAssignments,
  usePeerCredentialsQuery,
  useSshEnvironmentsQuery,
} from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field, Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { InlineLink } from '../../components/InlineLink';
import {
  Empty,
  ErrorState,
  SkeletonBlock,
  SkeletonList,
} from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useScopedProjectIdentityQuery } from '../../contexts/ProjectsContext';
import { peerPlacementRefusals } from '../../utils/executionPlacement';
import {
  peerStationLabel,
  selectablePeerStations,
} from '../../utils/peerEnvironmentOptions';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { stationSectionPath } from '../station/station-sections';

type Props = {
  slug: string;
  localProjectId: string;
  items: ProviderWorkItem[];
};
type Scope = ApiRequestScope & { isCurrent: () => boolean };
const states: Record<FlowFleetAssignment['state'], string> = {
  queued: 'Waiting to send',
  claiming: 'Reserving the issue',
  sent: 'Waiting for confirmation',
  accepted: 'Accepted',
  releasing: 'Releasing the issue',
  closed: 'Closed',
};
const outcomes: Record<NonNullable<FlowFleetAssignment['outcome']>, string> = {
  completed: 'Finished',
  canceled: WORK_STATUS_WORDS.canceled,
  refused: 'Declined',
  error: WORK_STATUS_WORDS.failed,
  aborted: SESSION_STATUS_WORDS.stopped,
  interrupted: SESSION_STATUS_WORDS.interrupted,
  exited: 'Session ended',
};

export function FlowFleetDispatch(props: Props) {
  const scope = useHostRequestAuthorityScope();
  if (!scope) return null;
  return (
    <Assignments
      key={JSON.stringify([
        scope.apiBase,
        scope.authorityKey,
        props.localProjectId,
        props.slug,
      ])}
      scope={scope}
      {...props}
    />
  );
}

function Assignments({
  scope,
  slug,
  localProjectId,
  items,
}: Props & { scope: Scope }) {
  const { query, update } = useFlowFleetAssignments(
    scope,
    slug,
    localProjectId,
  );
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const [itemId, setItemId] = useState('');
  const [destination, setDestination] = useState('');
  const [agentId, setAgentId] = useState('');
  const [resource, setResource] = useState('');
  const enabled = expanded && query.isSuccess;
  const peers = usePeerCredentialsQuery({ enabled, requestScope: scope });
  const ssh = useSshEnvironmentsQuery({ enabled });
  const identity = useScopedProjectIdentityQuery(slug, {
    enabled,
    expectedProjectId: localProjectId,
  });
  const destinations = selectablePeerStations(peers.data, ssh.data).filter(
    (peer) => peerPlacementRefusals(peer).length === 0,
  );
  const peerKey = (row: (typeof destinations)[number]) =>
    JSON.stringify([row.environmentId, row.updatedAt]);
  const chosen = destinations.find((row) => peerKey(row) === destination);
  const agents = useDelegationOptionsQuery(
    { environmentId: chosen?.environmentId },
    scope.apiBase,
    {
      requestScope: scope,
      enabled: enabled && !!chosen,
    },
  );
  const targets =
    chosen && agents.data?.environment.id === chosen.environmentId
      ? agents.data.targets.filter((agent) => agent.ready)
      : [];
  const manifest = identity.data?.identity;
  const repos = manifest?.repos ?? [];
  const repo =
    repos.length === 1 ? repos[0] : repos.find((row) => row.id === resource);
  const active = query.data?.filter((item) => item.state !== 'closed') ?? [];
  const ready = items.flatMap((item) => {
    const ref =
      item.provider.kind === 'flow-agents-github' &&
      item.workItemRef &&
      canonicalGitHubWorkItemRef(item.workItemRef);
    return ref && !active.some((row) => row.workItemRef === ref)
      ? [{ ref, label: `${issueLabel(ref)} · ${item.title}` }]
      : [];
  });
  if (query.isError) {
    if (
      query.error instanceof StationHttpError &&
      [403, 404].includes(query.error.status)
    )
      return null;
    return (
      <ErrorState
        title="Couldn't load remote assignments"
        variant="compact"
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (query.isPending)
    return <SkeletonList count={1} label="Checking remote assignments" />;
  if (!ready.length && !query.data?.length) return null;
  const failed = [peers, ssh, identity, ...(chosen ? [agents] : [])].find(
    (result) => result.isError,
  );
  const waiting = peers.isPending || ssh.isPending || identity.isPending;
  const selectedIssue = ready.find((row) => row.ref === itemId);
  const canSend = Boolean(
    !waiting &&
      !failed &&
      chosen &&
      repo &&
      selectedIssue &&
      targets.some((target) => target.id === agentId),
  );
  const last = query.data?.find((row) => row.state === 'closed');
  const change = (
    item: FlowFleetAssignment,
    action: 'check' | 'cancel' | 'retry',
  ) => {
    if (!scope.isCurrent() || update.isPending) return;
    update.mutate({ action, requestId: item.requestId, localProjectId });
  };
  return (
    <section
      className="project-tasks-section__assignments content-stack"
      aria-label="Remote assignments"
    >
      <DisclosureToggle
        expanded={expanded}
        controls={id}
        onToggle={() => setExpanded(!expanded)}
      >
        Assign to another Station
        {active.length > 0 ? ` · ${active.length} open` : ''}
      </DisclosureToggle>
      {expanded && (
        <div id={id} className="content-stack">
          {[...active, ...(last ? [last] : [])].map((item) => (
            <AssignmentRow
              key={item.requestId}
              item={item}
              peers={destinations}
              loading={peers.isPending || ssh.isPending}
              busy={update.isPending}
              onChange={change}
            />
          ))}
          {update.isError && (
            <ErrorState
              variant="compact"
              title="Couldn't confirm the assignment"
              description="Refresh to check its status."
              onRetry={() => {
                update.reset();
                void query.refetch();
              }}
            />
          )}
          {ready.length > 0 &&
            (failed ? (
              <ErrorState
                title="Couldn't load assignment options"
                variant="compact"
                onRetry={() => void failed.refetch()}
              />
            ) : waiting ? (
              <SkeletonBlock
                count={2}
                label="Checking connections and folders"
              />
            ) : !destinations.length ? (
              <p>
                <InlineLink to={stationSectionPath('stations')}>
                  Connect a Station for tasks
                </InlineLink>{' '}
                to assign this issue.
              </p>
            ) : !repos.length ? (
              <p>Prepare a Project folder for remote work first.</p>
            ) : (
              <>
                <div className="project-tasks-section__assignment-fields">
                  <Field label="Ready issue" htmlFor={`${id}-item`}>
                    <div className="project-tasks-section__issue-picker">
                      <Select
                        id={`${id}-item`}
                        value={selectedIssue?.ref ?? ''}
                        onChange={(event) => setItemId(event.target.value)}
                      >
                        <option value="">Choose an issue</option>
                        {ready.map((row) => (
                          <option key={row.ref} value={row.ref}>
                            {row.label}
                          </option>
                        ))}
                      </Select>
                      {selectedIssue && (
                        <span
                          aria-hidden="true"
                          className="control control--select project-tasks-section__issue-value"
                        >
                          {selectedIssue.label}
                        </span>
                      )}
                    </div>
                  </Field>
                  <Field label="Station" htmlFor={`${id}-station`}>
                    <Select
                      id={`${id}-station`}
                      value={chosen ? destination : ''}
                      onChange={(event) => {
                        setDestination(event.target.value);
                        setAgentId('');
                      }}
                    >
                      <option value="">Choose a Station</option>
                      {destinations.map((row) => (
                        <option key={row.environmentId} value={peerKey(row)}>
                          {peerStationLabel(row)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {repos.length > 1 && (
                    <Field label="Project folder" htmlFor={`${id}-folder`}>
                      <Select
                        id={`${id}-folder`}
                        value={resource}
                        onChange={(event) => setResource(event.target.value)}
                      >
                        <option value="">Choose a folder</option>
                        {repos.map((row) => (
                          <option key={row.id} value={row.id}>
                            {row.label ?? row.id}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )}
                  {chosen &&
                    (agents.isPending ? (
                      <SkeletonBlock count={1} label="Checking workers" />
                    ) : !targets.length ? (
                      <Empty
                        variant="compact"
                        label="Workers unavailable"
                        description="Choose another Station or check its worker setup."
                      />
                    ) : (
                      <Field label="Worker" htmlFor={`${id}-agent`}>
                        <Select
                          id={`${id}-agent`}
                          value={agentId}
                          onChange={(event) => setAgentId(event.target.value)}
                        >
                          <option value="">Choose a worker</option>
                          {targets.map((row) => (
                            <option key={row.id} value={row.id}>
                              {row.name}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    ))}
                </div>
                <p>
                  {chosen
                    ? `Send the issue reference to ${peerStationLabel(chosen)}`
                    : 'Send the issue reference'}{' '}
                  for work in {repo?.label ?? repo?.id ?? 'the selected folder'}
                  . If the Station is busy, you can retry here.
                </p>
                <ActionRow
                  overflowLabel="Assignment actions"
                  primary={
                    <Button
                      variant="primary"
                      disabled={!canSend || update.isPending}
                      onClick={() => {
                        if (
                          !scope.isCurrent() ||
                          !chosen ||
                          !manifest ||
                          !repo ||
                          !canSend ||
                          update.isPending
                        )
                          return;
                        update.mutate(
                          {
                            action: 'send',
                            input: {
                              localProjectId,
                              portableProjectId: manifest.id,
                              requestId: randomCorrelationId(),
                              workItemRef: itemId,
                              resourceId: repo.id,
                              environmentId: chosen.environmentId,
                              peerUpdatedAt: chosen.updatedAt,
                              agentId,
                            },
                          },
                          { onSuccess: () => setItemId('') },
                        );
                      }}
                    >
                      Assign issue
                    </Button>
                  }
                />
              </>
            ))}
        </div>
      )}
    </section>
  );
}

function issueLabel(ref: string) {
  return ref.replace(/^github:/, '');
}

function AssignmentRow({
  item,
  peers,
  busy,
  loading,
  onChange,
}: {
  item: FlowFleetAssignment;
  peers: PeerCredentialSummary[];
  busy: boolean;
  loading: boolean;
  onChange: (
    item: FlowFleetAssignment,
    action: 'check' | 'cancel' | 'retry',
  ) => void;
}) {
  const peer = peers.find(
    (row) =>
      row.environmentId === item.environmentId &&
      row.updatedAt === item.peerUpdatedAt,
  );
  const queued = item.state === 'queued';
  const changed = queued && !loading && !peer;
  const label = issueLabel(item.workItemRef);
  return (
    <div className="project-tasks-section__assignment content-stack">
      <strong>
        {label} · {peer ? peerStationLabel(peer) : item.environmentId}
      </strong>
      <span role="status">
        {item.state === 'closed' && item.outcome
          ? outcomes[item.outcome]
          : states[item.state]}{' '}
        · {item.agentId}
      </span>
      {changed ? (
        <p>
          The saved connection changed. Cancel this assignment to choose a new
          destination.
        </p>
      ) : queued ? (
        <p>Try again when this Station is available.</p>
      ) : null}
      {item.state === 'sent' && (
        <p>
          The task may be running. Check its status before starting other work.
        </p>
      )}
      {item.state === 'accepted' && (
        <p>Check status to release the issue when the task finishes.</p>
      )}
      {item.state !== 'closed' && (
        <ActionRow
          label={`Actions for ${label}`}
          overflowLabel="Assignment actions"
          primary={
            changed ? undefined : (
              <Button
                disabled={busy || (queued && loading)}
                onClick={() => onChange(item, queued ? 'retry' : 'check')}
              >
                {queued ? 'Try sending' : 'Check status'}
              </Button>
            )
          }
          secondary={
            queued ? (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => onChange(item, 'cancel')}
              >
                Cancel
              </Button>
            ) : undefined
          }
        />
      )}
    </div>
  );
}
