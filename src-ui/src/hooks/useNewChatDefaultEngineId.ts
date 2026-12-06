import { useAgents } from '../contexts/AgentsContext';
import { useConfig } from '../contexts/ConfigContext';

/**
 * The engine connection Station has recorded as the default for new chats, or
 * undefined while none is recorded. One reading for every list that tags the
 * default on its engine's row.
 */
export function useNewChatDefaultEngineId(): string | undefined {
  const config = useConfig();
  const agents = useAgents();
  return agents.find((agent) => agent.slug === config?.newChatDefault?.agent)
    ?.execution?.agentConnectionId;
}
