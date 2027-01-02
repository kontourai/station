import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import type { IntegrationViewModel } from '@kontourai/station-sdk';
import { agentReadinessState } from '../../components/AgentReadinessCell';
import { isEngineProvenanceAgent } from '../../components/agent-provenance';
import type { AgentData } from '../../contexts/AgentsContext';
import { joinNames } from '../../utils/joinNames';
import { toolProblem } from '../connections-hub/connection-section-signals';
import {
  buildEngineRows,
  type NotConnectedRow,
  stationEngineCanRun,
} from '../engines/engine-rows';
import type { ProviderConnection } from '../provider-settings/types';

export const AGENT_DEFINITION =
  'An agent is instructions, skills and tools, running on an engine, provider, account and model.';

export function agentToolProblem(
  agent: Pick<AgentData, 'toolsConfig'>,
  integrations: readonly IntegrationViewModel[],
): string | undefined {
  const signIn: string[] = [];
  let setup: string | undefined;
  let off: string | undefined;
  for (const id of new Set(agent.toolsConfig?.mcpServers)) {
    const integration = integrations.find((item) => item.id === id);
    if (!integration) continue;
    const name = integration.displayName ?? id;
    const problem = toolProblem(integration);
    if (problem?.fix.label === 'Sign in') signIn.push(name);
    if (problem?.fix.label === 'Set up') setup ??= problem.words;
    if (integration.enabled === false) off ??= `${name} is turned off`;
  }
  if (signIn.length > 2) return `${signIn.length} tool servers need sign-in`;
  if (signIn.length > 0) {
    return `${joinNames(signIn)} ${signIn.length === 1 ? 'needs' : 'need'} sign-in`;
  }
  return setup ?? off;
}

export function buildAgentList({
  agents,
  engines,
  providers,
  unconnected,
  readinessKnown,
  managedStateFor,
}: {
  agents: readonly AgentData[];
  engines: readonly AgentConnectionView[];
  providers: readonly ProviderConnection[];
  unconnected: readonly NotConnectedRow[];
  readinessKnown: boolean;
  managedStateFor: Parameters<typeof stationEngineCanRun>[0]['managedStateFor'];
}) {
  const authored = agents
    .filter(
      (agent) => agent.slug !== 'station' && !isEngineProvenanceAgent(agent),
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((agent) => ({
      agent,
      status: readinessKnown ? agentReadinessState(agent, 'list') : undefined,
    }));
  const stationAgent = agents.find((agent) => agent.slug === 'station');
  const stationReady =
    readinessKnown &&
    stationEngineCanRun({
      engines,
      providers,
      agents: [...agents],
      managedStateFor,
    });
  const station = stationAgent
    ? {
        agent: stationAgent,
        status: !readinessKnown
          ? undefined
          : stationAgent.readiness
            ? agentReadinessState(stationAgent, 'list')
            : stationReady
              ? ({ label: 'Ready', tone: 'positive' } as const)
              : ({ label: 'Needs attention', tone: 'caution' } as const),
      }
    : undefined;
  const readyMade = buildEngineRows({
    connections: engines,
    detected: [],
    notConnected: unconnected,
    providers,
    isDisallowed: (engine) => managedStateFor(engine)?.disallowed === true,
  })
    .filter((engine) => !engine.builtIn && engine.group !== 'found')
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((engine) => ({
      engine,
      agent: agents.find(
        (agent) =>
          agent.slug !== 'station' &&
          isEngineProvenanceAgent(agent) &&
          agent.execution?.agentConnectionId === engine.id,
      ),
    }));
  return { authored, station, readyMade };
}
