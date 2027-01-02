import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  useAgentsQuery,
  useEngineConnectionsQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { ActionOverflowMenu } from '../../components/ActionOverflowMenu';
import {
  type AgentFixRoute,
  AgentReadinessCell,
  agentFixLabel,
  agentFixRoute,
} from '../../components/AgentReadinessCell';
import {
  AUTHORED_BAND_LABEL,
  ENGINE_BAND_LABEL,
} from '../../components/agent-provenance';
import { agentRunnability } from '../../components/agent-runnability';
import { Button } from '../../components/Button';
import { type ContextMenuAction } from '../../components/ContextMenu';
import { InlineLink } from '../../components/InlineLink';
import { useItemContextMenu } from '../../components/ItemContextMenu';
import { AgentIcon, agentIconEngineId } from '../../components/icons/AgentIcon';
import {
  BrandIcon,
  resolveBrandKey,
  sameEngineMark,
} from '../../components/icons/BrandIcon';
import {
  BrainGlyph,
  DocumentGlyph,
  EngineGlyph,
  PeopleGlyph,
  PlugGlyph,
  PlusGlyph,
  WarningGlyph,
} from '../../components/icons/Glyph';
import { ModelIcon } from '../../components/icons/ModelIcon';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { useWarningVisibility } from '../../components/notifications/hidden-warnings';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { PageFrameActions, usePageHeader } from '../../components/page-frame';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { WarningNote } from '../../components/state/WarningNote';
import type { AgentData } from '../../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useUnregisteredACPConnections } from '../../hooks/useACPConnections';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useListLayout } from '../../hooks/useListLayout';
import { useManagedEngineStateFor } from '../../hooks/useManagedEngines';
import { agentRunsOn } from '../../lib/agentRunsOn';
import { userFacingErrorMessage } from '../../utils/errorText';
import { connectionEngineId } from '../../utils/execution';
import { describeStationFailure } from '../../utils/stationFailure';
import { engineRoute } from '../engines/engine-rows';
import {
  AGENT_DEFINITION,
  agentToolProblem,
  buildAgentList,
} from './agentListModel';
import './AgentsListPage.css';

type ListStatus = {
  label: string;
  tone: ComponentProps<typeof StatusChip>['tone'];
  reason?: string;
  className?: string;
};

// Keep the agent's artwork or initials distinct from its engine below.
function agentArtwork({ slug, name, icon }: AgentData) {
  return { slug, name, icon };
}

function RunsOnLabel({
  agent,
  engines,
  providers,
}: {
  agent: AgentData;
  engines: readonly ConnectionConfig[];
  providers: readonly ConnectionConfig[];
}) {
  const scope = useHostRequestAuthorityScope();
  const config = useConfig();
  const connectionId = agent.execution?.agentConnectionId ?? '';
  const engine = engines.find((item) => item.id === connectionId);
  const accounts = useEngineAccountsQuery(
    connectionId,
    scope as NonNullable<typeof scope>,
    !!scope &&
      !!engine &&
      !engine.config.proxyConnectionId &&
      ['claude', 'codex', 'muse'].includes(engine.type),
  );
  const route = agentRunsOn(agent, engines, providers, {
    providerId: config?.defaultLLMProvider,
    model: config?.defaultModel,
    accounts: accounts.data,
  });
  const { engineId, modelId, model } = route;
  const brand = engineId && resolveBrandKey(engineId);
  const engineIcon = brand ? undefined : agent.engineIcon;
  const repeatsAvatar = agent.icon
    ? agent.icon === (brand ? `brand:${brand}` : engineIcon)
    : !!brand &&
      sameEngineMark(agentIconEngineId(agentArtwork(agent)), engineId);
  const option =
    modelId &&
    agent.modelOptions?.find(
      (entry) => entry.id === modelId || entry.originalId === modelId,
    );
  return (
    <span className="agents-list__runs-on">
      <span className="agents-list__engine">
        <BrandIcon
          name={route.engine}
          engineId={repeatsAvatar ? undefined : engineId}
          icon={repeatsAvatar ? undefined : engineIcon}
          allowSafeImageIcon
          size={20}
          fallback={<EngineGlyph />}
        />
        {route.engine}
      </span>
      {modelId && model && (
        <span className="agents-list__model">
          <ModelIcon
            adjacentEngineId={engineId}
            adjacentIcons={[agent.icon, engineIcon]}
            model={option || { id: modelId, name: model }}
            size={20}
            fallback={<BrainGlyph />}
          />
          {model}
        </span>
      )}
      {(route.provider || route.account) && (
        <span className="agents-list__access">
          {route.provider && (
            <span>
              <PlugGlyph />
              {route.provider}
            </span>
          )}
          {route.account && (
            <span>
              <PeopleGlyph />
              {route.account}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

function RosterHead({ readyMade = false }: { readyMade?: boolean }) {
  return (
    <div className="agents-list__columns" aria-hidden="true">
      {[readyMade ? 'Name' : 'Agent', 'Engine', 'Model'].map((label) => (
        <span key={label}>{label}</span>
      ))}
    </div>
  );
}

function AgentListRow({
  agent,
  name,
  to,
  status,
  tool,
  engineIcon,
  runsOn,
  controls,
  actions = [],
}: {
  agent?: AgentData;
  name: string;
  to: string;
  status?: ListStatus;
  tool?: string;
  engineIcon?: ReactNode;
  runsOn: ReactNode;
  controls?: ReactNode;
  /** What `controls` does, as rows of the row's right-click menu. */
  actions?: readonly ContextMenuAction[];
}) {
  const { navigate } = useNavigation();
  const description = agent ? agent.description?.trim() : 'Engine';
  const { gesture, menu } = useItemContextMenu({
    label: `Actions for ${name}`,
    // Open alone is the row itself: no menu for it.
    actions: actions.length
      ? [
          {
            key: 'open',
            label: agent ? 'Open agent' : 'Open engine',
            onSelect: () => navigate(to),
          },
          ...actions,
        ]
      : [],
  });
  return (
    <PageRow
      className={
        controls
          ? 'agents-list__row page-row--prominent'
          : 'agents-list__row page-row--prominent page-row--control-inline'
      }
      statusPlacement="label"
      gesture={gesture}
      title={name}
      to={to}
      icon={
        agent ? <AgentIcon agent={agentArtwork(agent)} size={36} /> : engineIcon
      }
      description={
        (runsOn || status?.reason || tool || description) && (
          <>
            {status?.reason || tool ? (
              <span className="agents-list__issues">
                {status?.reason && (
                  <span>
                    <WarningGlyph />
                    {status.reason}
                  </span>
                )}
                {tool && (
                  <span>
                    <WarningGlyph />
                    {tool}
                  </span>
                )}
              </span>
            ) : description ? (
              <span className="agents-list__description">
                {agent ? <DocumentGlyph /> : <EngineGlyph />}
                <span>{description}</span>
              </span>
            ) : null}
            {runsOn}
          </>
        )
      }
      status={
        status && (
          <StatusChip tone={status.tone} className={status.className}>
            {status.label}
          </StatusChip>
        )
      }
      control={controls}
    >
      {menu}
    </PageRow>
  );
}

export function AgentsListPage({
  agents: fallbackAgents,
  onNew,
  onCopy,
  onFix,
  onChat,
  onDelete,
}: {
  agents: AgentData[];
  onNew: () => void;
  onCopy: (agent: AgentData) => void;
  onFix?: (agent: AgentData, route: AgentFixRoute) => void;
  onChat?: (agent: AgentData) => void;
  /** Deletes the agent; rejects when the Station refuses. */
  onDelete?: (agent: AgentData) => Promise<unknown>;
}) {
  const { navigate } = useNavigation();
  const { ref: page, layout } = useListLayout();
  const [deleting, setDeleting] = useState<AgentData | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const query = useAgentsQuery();
  const agents = query.data ?? fallbackAgents;
  const { data: engines = [] } = useEngineConnectionsQuery();
  const { data: providers = [] } = useModelConnectionsQuery();
  const { data: unconnected = [] } = useUnregisteredACPConnections();
  const { data: integrations = [] } = useIntegrationsQuery();
  const managedStateFor = useManagedEngineStateFor();
  const mobile = useIsMobile();
  const devicePresentation = useDevicePresentation();
  const { authored, station, readyMade } = buildAgentList({
    agents,
    engines,
    providers,
    unconnected: unconnected.map(
      ({ id, name, status, enabled, registryId }) => ({
        id,
        name,
        slow: status === 'slow',
        enabled,
        registryId,
      }),
    ),
    readinessKnown: query.catalogState !== 'reconciling',
    managedStateFor,
  });
  const hasRows = authored.length > 0 || !!station || readyMade.length > 0;

  const staleAgents = query.isError && hasRows;
  const { hidden, onHide } = useWarningVisibility(
    'agents',
    staleAgents
      ? {
          label: 'Agents could not be refreshed',
          fingerprint: JSON.stringify([
            query.dataUpdatedAt,
            describeStationFailure(query.error).body,
          ]),
        }
      : query.dataUpdatedAt && !query.isError
        ? null
        : undefined,
  );

  usePageHeader({ subtitle: AGENT_DEFINITION });

  const copyRow = (agent: AgentData): ContextMenuAction => ({
    key: 'copy',
    label: 'Copy to customize',
    onSelect: () => onCopy(agent),
  });

  /** What your own agent's page offers, under the page's own conditions. */
  const ownRows = (agent: AgentData): ContextMenuAction[] => {
    const acp = agent.engineConnectionType === 'acp';
    return [
      ...(onChat && agentRunnability(agent).runnable
        ? [{ key: 'chat', label: 'Chat', onSelect: () => onChat(agent) }]
        : []),
      ...(acp
        ? []
        : [
            {
              key: 'duplicate',
              label: 'Duplicate',
              onSelect: () => onCopy(agent),
            },
          ]),
      // A plugin's agent is unlocked on its page, never from here.
      ...(onDelete && !acp && !agent.plugin
        ? [
            {
              key: 'delete',
              label: 'Delete',
              tone: 'danger' as const,
              onSelect: () => setDeleting(agent),
            },
          ]
        : []),
    ];
  };

  async function confirmDelete() {
    if (!deleting || !onDelete) return;
    setDeletePending(true);
    try {
      await onDelete(deleting);
      setDeleting(null);
      setDeleteError(null);
      // The row, where focus came from, is going away.
      requestAnimationFrame(() => page.current?.focus());
    } catch (error) {
      setDeleteError(userFacingErrorMessage(error));
    } finally {
      setDeletePending(false);
    }
  }

  /** The row's repair button, as a menu row: same words, same route. */
  function fixRows(agent: AgentData, status?: ListStatus): ContextMenuAction[] {
    const label = status?.tone === 'caution' && onFix && agentFixLabel(agent);
    const route = agentFixRoute(agent);
    return label && route
      ? [{ key: 'fix', label, onSelect: () => onFix(agent, route) }]
      : [];
  }

  function copyAction(agent: AgentData) {
    return mobile ? (
      <ActionOverflowMenu
        label={`More actions for ${agent.name}`}
        actions={[copyRow(agent)]}
      />
    ) : (
      <Button variant="secondary" size="sm" onClick={() => onCopy(agent)}>
        Copy to customize
      </Button>
    );
  }

  return (
    <div
      ref={page}
      data-layout={layout}
      tabIndex={-1}
      className="agents-list content-stack"
    >
      <ConfirmModal
        isOpen={deleting !== null}
        title="Delete agent"
        message={`Are you sure you want to delete "${deleting?.name}"? This cannot be undone.`}
        confirmLabel="Delete"
        variant="danger"
        pending={deletePending}
        error={deleteError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          setDeleting(null);
          setDeleteError(null);
        }}
      />
      <PageFrameActions>
        <Button variant="primary" aria-label="New agent" onClick={onNew}>
          <PlusGlyph />
          {mobile ? 'New' : 'New agent'}
        </Button>
      </PageFrameActions>
      {staleAgents && !hidden && (
        <WarningNote onHide={onHide} onRetry={() => void query.refetch()}>
          <strong>Couldn't refresh agents</strong>{' '}
          <span>This list may be out of date.</span>
        </WarningNote>
      )}
      {query.isError && !hasRows && (
        <ErrorState
          title="Couldn't load agents"
          action={
            <Button size="sm" onClick={() => void query.refetch()}>
              Retry
            </Button>
          }
        />
      )}
      {query.isLoading && !hasRows && <SkeletonList count={3} />}
      {(authored.length > 0 || query.isSuccess) && (
        <PageGroup label={AUTHORED_BAND_LABEL}>
          {authored.length === 0 ? (
            <Empty
              label="No agents of your own yet"
              action={<Button onClick={onNew}>New agent</Button>}
            />
          ) : (
            <PageGroupList>
              <RosterHead />
              {authored.map(({ agent, status }) => (
                <AgentListRow
                  key={agent.slug}
                  agent={agent}
                  name={agent.name}
                  to={`/agents/${encodeURIComponent(agent.slug)}`}
                  status={status}
                  tool={agentToolProblem(agent, integrations)}
                  runsOn={
                    <RunsOnLabel
                      agent={agent}
                      engines={engines}
                      providers={providers}
                    />
                  }
                  actions={[...fixRows(agent, status), ...ownRows(agent)]}
                  controls={
                    status?.tone === 'caution' &&
                    onFix &&
                    agentFixLabel(agent) && (
                      <AgentReadinessCell
                        part="action"
                        agent={agent}
                        agentName={agent.name}
                        devicePresentation={devicePresentation}
                        onFix={(route) => onFix(agent, route)}
                      />
                    )
                  }
                />
              ))}
            </PageGroupList>
          )}
        </PageGroup>
      )}
      {(station || readyMade.length > 0) && (
        <PageGroup label={ENGINE_BAND_LABEL}>
          <PageGroupList>
            {(station || readyMade.some(({ agent }) => agent)) && (
              <RosterHead readyMade />
            )}
            {station && (
              <AgentListRow
                agent={station.agent}
                name="Station Assistant"
                to="/agents/station"
                status={station.status}
                tool={agentToolProblem(station.agent, integrations)}
                runsOn={
                  <RunsOnLabel
                    agent={station.agent}
                    engines={engines}
                    providers={providers}
                  />
                }
                actions={[
                  ...(station.status?.tone === 'caution' &&
                  providers.length === 0
                    ? [
                        {
                          key: 'provider',
                          label: 'Add a provider',
                          onSelect: () => navigate('/customize/providers/new'),
                        },
                      ]
                    : []),
                  copyRow(station.agent),
                ]}
                controls={
                  <div className="agents-list__actions">
                    {station.status?.tone === 'caution' &&
                      providers.length === 0 && (
                        <InlineLink to="/customize/providers/new">
                          Add a provider
                        </InlineLink>
                      )}
                    {copyAction(station.agent)}
                  </div>
                }
              />
            )}
            {readyMade.map(({ engine, agent }) => (
              <AgentListRow
                key={engine.id}
                agent={agent}
                name={agent?.name ?? engine.name}
                to={
                  agent
                    ? `/agents/${encodeURIComponent(agent.slug)}`
                    : engineRoute(engine.id)
                }
                engineIcon={
                  <BrandIcon
                    name={engine.name}
                    id={engine.id}
                    engineId={
                      engine.connection
                        ? connectionEngineId(engine.connection)
                        : undefined
                    }
                    icon={
                      typeof engine.connection?.config.icon === 'string'
                        ? engine.connection.config.icon
                        : undefined
                    }
                    identiconSeed={`engine:${engine.id}`}
                    size={36}
                  />
                }
                status={{ ...engine.status, reason: engine.reason }}
                tool={agent && agentToolProblem(agent, integrations)}
                runsOn={
                  agent && (
                    <RunsOnLabel
                      agent={agent}
                      engines={engines}
                      providers={providers}
                    />
                  )
                }
                actions={agent && [copyRow(agent)]}
                controls={agent && copyAction(agent)}
              />
            ))}
          </PageGroupList>
        </PageGroup>
      )}
    </div>
  );
}
