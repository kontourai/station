import { useAgents } from '../contexts/AgentsContext';
import { useConfig } from '../contexts/ConfigContext';
import type { AgentSummary } from '../types';

export function chatEngineConnectionId(
  agent: Pick<AgentSummary, 'engineId' | 'execution'> | undefined,
): string | undefined {
  return (
    agent?.execution?.agentConnectionId ??
    (agent?.engineId === 'station' ? 'station' : undefined)
  );
}

/**
 * The engine connection Station has recorded as the default for new chats, or
 * undefined while none is recorded. One reading for every list that tags the
 * default on its engine's row.
 */
export function useNewChatDefaultEngineId(): string | undefined {
  const config = useConfig();
  const agents = useAgents();
  return chatEngineConnectionId(
    agents.find((agent) => agent.slug === config?.newChatDefault?.agent),
  );
}
