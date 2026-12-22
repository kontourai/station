import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import {
  useAgentsQuery,
  useEngineConnectionsQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import type { ComponentProps, ReactNode } from 'react';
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
import { Button } from '../../components/Button';
import type { ContextMenuAction } from '../../components/ContextMenu';
import { InlineLink } from '../../components/InlineLink';
import { AgentIcon } from '../../components/icons/AgentIcon';
import { BrandIcon } from '../../components/icons/BrandIcon';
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
import { useItemContextMenu } from '../../hooks/useItemMenu';
import { useManagedEngineStateFor } from '../../hooks/useManagedEngines';
import { agentRunsOn } from '../../lib/agentRunsOn';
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
};

function RunsOnLabel({
  agent,
  engines,
  providers,
  fallback,
}: {
  agent: AgentData | undefined;
  engines: readonly ConnectionConfig[];
  providers: readonly ConnectionConfig[];
  fallback?: string;
}) {
  const scope = useHostRequestAuthorityScope();
  const config = useConfig();
  const connectionId = agent?.execution?.agentConnectionId ?? '';
  const engine = engines.find((item) => item.id === connectionId);
  const accounts = useEngineAccountsQuery(
    connectionId,
    scope as NonNullable<typeof scope>,
    !!scope &&
      !!engine &&
      !engine.config.proxyConnectionId &&
      ['claude', 'codex', 'muse'].includes(engine.type),
  );
  const route = agent
    ? agentRunsOn(agent, engines, providers, {
        providerId: config?.defaultLLMProvider,
        model: config?.defaultModel,
        accounts: accounts.data,
      }).text
    : fallback;
  return route ? <span className="agents-list__runs-on">{route}</span> : null;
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
      className="agents-list__row"
      gesture={gesture}
      title={name}
      to={to}
      icon={agent ? <AgentIcon agent={agent} size="small" /> : engineIcon}
      description={
        <>
          {runsOn}
          {status?.reason && <span>{status.reason}</span>}
          {tool && <span className="agents-list__problem">{tool}</span>}
        </>
      }
      status={
        status && <StatusChip tone={status.tone}>{status.label}</StatusChip>
      }
      control={
        controls && (
          <>
            {controls}
            {menu}
          </>
        )
      }
    />
  );
}

export function AgentsListPage({
  agents: fallbackAgents,
  onNew,
  onCopy,
  onFix,
}: {
  agents: AgentData[];
  onNew: () => void;
  onCopy: (agent: AgentData) => void;
  onFix?: (agent: AgentData, route: AgentFixRoute) => void;
}) {
  const { navigate } = useNavigation();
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
    <div className="agents-list content-stack">
      <PageFrameActions>
        <Button
          variant="primary"
          size="sm"
          aria-label="New agent"
          onClick={onNew}
        >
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
                  actions={fixRows(agent, status)}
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
                    size={24}
                  />
                }
                status={{ ...engine.status, reason: engine.reason }}
                tool={agent && agentToolProblem(agent, integrations)}
                runsOn={
                  <RunsOnLabel
                    agent={agent}
                    engines={engines}
                    providers={providers}
                    fallback={engine.name}
                  />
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
