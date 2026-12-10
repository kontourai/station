import {
  resolveEngineCapabilityMatrix,
  toolPolicyDeliveryExplanation,
  toolPolicyDeliveryLabel,
} from '@kontourai/station-contracts/engine-capability-matrix';
import type { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { Empty } from '@kontourai/ui/react';
import { InlineLink } from '../../components/InlineLink';
import type { AgentData } from '../../contexts/AgentsContext';

type EngineConnections = NonNullable<
  ReturnType<typeof useEngineConnectionsQuery>['data']
>;

export function AgentPermissionRules({
  agents,
  engines,
}: {
  agents: readonly AgentData[];
  engines: EngineConnections;
}) {
  if (!agents.length)
    return <Empty variant="compact" label="Add an agent to view its rules" />;
  return (
    <details>
      <summary>Rules by agent</summary>
      {agents.map((agent) => {
        const connectionId = agent.execution?.agentConnectionId;
        const connection = engines.find(({ id }) => id === connectionId);
        const delivery =
          connectionId && !connection
            ? undefined
            : resolveEngineCapabilityMatrix(connectionId, connection)
                .toolPolicy;
        const rules = agent.toolsConfig?.autoApprove ?? [];
        return (
          <div key={agent.slug} className="content-stack">
            <h5>
              <InlineLink to={`/agents/${encodeURIComponent(agent.slug)}`}>
                {agent.name}
              </InlineLink>
            </h5>
            <p>
              {toolPolicyDeliveryLabel(delivery)}.{' '}
              {toolPolicyDeliveryExplanation(delivery)}
            </p>
            {rules.length > 0 && (
              <ul aria-label={`${agent.name} always-allowed tools`}>
                {rules.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </details>
  );
}
