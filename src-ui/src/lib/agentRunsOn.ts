import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';

// TODO(lane S1): use the shared agentRunsOn implementation when S1 integrates.
export function agentRunsOn(agent: EnrichedAgentProjection) {
  const engine =
    agent.engineDisplayName ??
    (agent.execution?.agentConnectionId ? undefined : 'Station');
  const model = agent.model;
  return { engine, model, text: [engine, model].filter(Boolean).join(' · ') };
}
