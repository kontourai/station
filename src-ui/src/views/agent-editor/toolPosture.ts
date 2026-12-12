import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import type { ApprovalMode } from '@kontourai/station-contracts/provider';
import {
  mcpToolApprovalKey,
  mcpToolApprovalPrefixes,
  resolveAuthoredToolApproval,
} from '@kontourai/station-shared/mcp-tool-selection';
import type { AgentFormData } from './types';

export function engineSupportsToolAsk(
  engineId: EnrichedAgentProjection['engineId'],
): boolean {
  return engineId === 'station' || engineId === 'claude';
}

function sourceWildcards(serverId: string): string[] {
  return mcpToolApprovalPrefixes(serverId).map((prefix) => `${prefix}*`);
}

export function toolPosture(
  agent: Pick<EnrichedAgentProjection, 'engineId' | 'toolsConfig'> & {
    execution?: { approvalMode?: ApprovalMode };
  },
  serverId: string,
  stationDefault?: ApprovalMode,
): 'ask' | 'always' | 'engine' {
  if (!engineSupportsToolAsk(agent.engineId)) return 'engine';
  const approval = resolveAuthoredToolApproval(
    sourceWildcards(serverId),
    agent.toolsConfig?.autoApprove,
    agent.toolsConfig?.askBeforeUse,
    mcpToolApprovalKey(serverId),
  );
  return (
    approval ??
    ((agent.execution?.approvalMode ?? stationDefault) === 'never'
      ? 'always'
      : 'ask')
  );
}

export function setToolPosture(
  form: AgentFormData,
  serverId: string,
  posture: 'ask' | 'always',
  instanceId?: string,
): AgentFormData {
  const key = mcpToolApprovalKey(serverId);
  const wildcards = sourceWildcards(serverId);
  const otherRules = (rules: readonly string[] = []) =>
    rules.filter((rule) => !wildcards.includes(rule));
  const consent = { ...form.toolSourceConsent };
  if (posture === 'always' && instanceId) consent[serverId] = instanceId;
  else delete consent[serverId];
  return {
    ...form,
    toolSourceConsent: consent,
    tools: {
      ...form.tools,
      autoApprove: [
        ...otherRules(form.tools.autoApprove),
        ...(posture === 'always' ? [key] : []),
      ],
      askBeforeUse: [
        ...otherRules(form.tools.askBeforeUse),
        ...(posture === 'ask' ? [key] : []),
      ],
    },
  };
}
