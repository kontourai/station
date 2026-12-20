import {
  type EngineCapabilityMatrix,
  resolveEngineCapabilityMatrix,
} from '@kontourai/station-contracts/engine-capability-matrix';
import { adapterToolRuleSupport } from '@kontourai/station-contracts/tool-rule-support';
import type { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { Empty } from '@kontourai/ui/react';
import { InfoTip } from '../../components/InfoTip';
import { InlineLink } from '../../components/InlineLink';
import {
  CheckGlyph,
  CloseGlyph,
  InfoGlyph,
  WarningGlyph,
} from '../../components/icons/Glyph';
import { StatusChip } from '../../components/StatusChip';
import type { AgentData } from '../../contexts/AgentsContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';

type EngineConnections = NonNullable<
  ReturnType<typeof useEngineConnectionsQuery>['data']
>;

const RULE_STATUS = {
  'eligible-calls': { label: 'Supported', tone: 'positive', Icon: CheckGlyph },
  'permission-hook': { label: 'Partial', tone: 'caution', Icon: WarningGlyph },
  unsupported: { label: 'Not supported', tone: 'neutral', Icon: CloseGlyph },
  unknown: { label: 'Unknown', tone: 'neutral', Icon: InfoGlyph },
} as const;

function ruleSupportDetail(
  matrix: EngineCapabilityMatrix | undefined,
  boundToolPreviewEnabled: boolean,
) {
  if (!matrix) return 'Connect this agent’s engine to check rule support.';
  switch (matrix.toolPolicy.state) {
    case 'native':
      return 'Station checks rules before the agent runs a tool.';
    case 'partial':
      return (
        matrix.toolPolicy.coverageLimit ??
        'Rules apply when the engine asks Station to approve a tool.'
      );
    case 'unsupported':
      return boundToolPreviewEnabled && matrix.toolPolicy.boundToolPreview
        ? matrix.toolPolicy.boundToolPreview.coverageLimit
        : 'This engine manages its own tool approvals.';
  }
}

export function AgentPermissionRules({
  agents,
  engines,
}: {
  agents: readonly AgentData[];
  engines: EngineConnections;
}) {
  const previews = useSurfaceVisibilityFlags();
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
        const preview =
          matrix?.toolPolicy.state === 'unsupported'
            ? matrix.toolPolicy.boundToolPreview
            : undefined;
        const boundToolPreviewEnabled = preview
          ? previews.has(preview.id)
          : false;
        const rules = agent.toolsConfig?.autoApprove ?? [];
        return (
          <div
            key={agent.slug}
            className="content-stack agent-permission-rules__group"
          >
            <h5 className="agent-permission-rules__heading">
              <InlineLink to={`/agents/${encodeURIComponent(agent.slug)}`}>
                {agent.name}
              </InlineLink>
              <InfoTip label={`${agent.name}’s rule support`}>
                {ruleSupportDetail(matrix, boundToolPreviewEnabled)}
              </InfoTip>
            </h5>
            {rules.length ? (
              <ul
                className="agent-permission-rules__list"
                aria-label={`${agent.name} always-allowed tools`}
                // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics when list markers are hidden.
                role="list"
              >
                {rules.map((rule) => {
                  const { label, tone, Icon } =
                    RULE_STATUS[
                      matrix
                        ? adapterToolRuleSupport(
                            matrix.engineId,
                            rule,
                            boundToolPreviewEnabled,
                          )
                        : 'unknown'
                    ];
                  return (
                    <li className="agent-permission-rules__row" key={rule}>
                      <strong>{rule}</strong>
                      <StatusChip tone={tone}>
                        <Icon />
                        {label}
                      </StatusChip>
                    </li>
                  );
                })}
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
