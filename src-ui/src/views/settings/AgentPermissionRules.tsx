import {
  type EngineCapabilityMatrix,
  resolveEngineCapabilityMatrix,
} from '@kontourai/station-contracts/engine-capability-matrix';
import { adapterToolRuleSupport } from '@kontourai/station-contracts/tool-rule-support';
import type { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { Empty } from '@kontourai/ui/react';
import { InlineLink } from '../../components/InlineLink';
import type { AgentData } from '../../contexts/AgentsContext';

type EngineConnections = NonNullable<
  ReturnType<typeof useEngineConnectionsQuery>['data']
>;

function ruleSupport(rule: string, matrix: EngineCapabilityMatrix | undefined) {
  if (!matrix) return 'Support unknown';
  const coverage = adapterToolRuleSupport(matrix.engineId, rule);
  if (coverage === 'eligible-calls') return 'Applies to eligible calls';
  if (coverage === 'permission-hook' && matrix.toolPolicy.state === 'partial')
    return (
      matrix.toolPolicy.coverageLimit ??
      'Applies to eligible calls the engine asks about'
    );
  return 'This rule does not apply';
}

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
        const matrix =
          connectionId && !connection
            ? undefined
            : resolveEngineCapabilityMatrix(connectionId, connection);
        const rules = agent.toolsConfig?.autoApprove ?? [];
        return (
          <div key={agent.slug} className="content-stack">
            <h5>
              <InlineLink to={`/agents/${encodeURIComponent(agent.slug)}`}>
                {agent.name}
              </InlineLink>
            </h5>
            {rules.length ? (
              <ul aria-label={`${agent.name} always-allowed tools`}>
                {rules.map((rule) => (
                  <li key={rule}>
                    <strong>{rule}</strong> · {ruleSupport(rule, matrix)}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty variant="compact" label="Add rules in Agent settings" />
            )}
          </div>
        );
      })}
    </details>
  );
}
