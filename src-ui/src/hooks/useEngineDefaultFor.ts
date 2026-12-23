import { useAgents } from '../contexts/AgentsContext';
import { useProjects } from '../contexts/ProjectsContext';
import {
  chatEngineConnectionId,
  useNewChatDefaultEngineId,
} from './useNewChatDefaultEngineId';

/**
 * What starts on this engine, for its **Default for** row ("New chats · Acme
 * Web"): New chats when the Station's default for new chats runs on it (the
 * line under the Engines list names that same default), then every Project
 * whose saved default Agent runs on it. The Project's default Agent is read
 * from the Project list, where it travels with the Project's other new-chat
 * defaults. An archived Project starts nothing and is left out. Empty when
 * nothing starts on the engine.
 */
export function useEngineDefaultFor(engineId: string): string[] {
  const newChatDefaultId = useNewChatDefaultEngineId();
  const agents = useAgents();
  const { projects } = useProjects();
  const projectNames = projects.flatMap((project) =>
    project.defaultAgent &&
    project.lifecycle?.state !== 'archived' &&
    chatEngineConnectionId(
      agents.find((agent) => agent.slug === project.defaultAgent),
    ) === engineId
      ? [project.name]
      : [],
  );
  return [
    ...(newChatDefaultId === engineId ? ['New chats'] : []),
    ...projectNames,
  ];
}
