import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import {
  mcpToolApprovalKey,
  resolveAuthoredToolApproval,
} from '@kontourai/station-shared/mcp-tool-selection';

export function engineSupportsToolAsk(
  engineId: EnrichedAgentProjection['engineId'],
): boolean {
  return engineId === 'station' || engineId === 'claude';
}

/** The source default for interactive calls. An individual tool can override it. */
export function toolPosture(
  agent: Pick<
    EnrichedAgentProjection,
    'engineId' | 'execution' | 'toolsConfig'
  >,
  serverId: string,
): 'ask' | 'always' | 'engine' {
  if (!engineSupportsToolAsk(agent.engineId)) return 'engine';
  const authored = resolveAuthoredToolApproval(
    [`${serverId}_*`],
    agent.toolsConfig?.autoApprove,
    agent.toolsConfig?.askBeforeUse,
    mcpToolApprovalKey(serverId),
  );
  if (authored) return authored;
  return agent.execution?.approvalMode === 'never' ? 'always' : 'ask';
}
