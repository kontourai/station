import {
  type AgentSpec,
  BUILTIN_STATION_AGENT_MCP_SERVER_IDS,
} from '@kontourai/station-contracts/agent';
import { STATION_AGENT_DISPLAY_NAME } from '@kontourai/station-contracts/agent-identity';
import type { KnowledgeStoreProvider } from '@kontourai/station-contracts/knowledge-store';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import type { ITool } from '../../runtime/types.js';
import { runtimeAgentKey } from '../agents/runtime-agent-identity.js';
import {
  hasProjectKnowledgeStore,
  projectMcpServers,
} from './project-tools.js';

export function createProjectNativeToolLoader(deps: {
  agentSpecs: Map<string, AgentSpec>;
  validateProjectTools?: (
    slug: string,
    spec: AgentSpec,
    project: ProjectConfig,
    servers: readonly string[],
  ) => void;
  getProject: (slug: string) => ProjectConfig;
  listRoots: KnowledgeStoreProvider['listRoots'];
  listAdapters?: KnowledgeStoreProvider['listAdapters'];
  hasAdditionalKnowledgeSources?: (projectId: string) => boolean;
  loadTools: (slug: string, spec: AgentSpec) => Promise<ITool[]>;
}) {
  return async (
    publicSlug: string,
    projectSlug: string,
  ): Promise<ITool[] | undefined> => {
    const slug = runtimeAgentKey(publicSlug);
    const original: AgentSpec | undefined =
      deps.agentSpecs.get(slug) ??
      (slug === 'default'
        ? {
            name: STATION_AGENT_DISPLAY_NAME,
            prompt: '',
            tools: {
              mcpServers: [...BUILTIN_STATION_AGENT_MCP_SERVER_IDS],
            },
          }
        : undefined);
    const project = deps.getProject(projectSlug);
    const servers = projectMcpServers(
      project,
      (await hasProjectKnowledgeStore(project.id, deps)) ||
        deps.hasAdditionalKnowledgeSources?.(project.id) === true,
    );
    if (original)
      deps.validateProjectTools?.(publicSlug, original, project, servers);
    if (!servers.length) return undefined;
    if (!original) throw new Error('Agent tool configuration is unavailable.');
    const additions = servers.filter(
      (id) => !original.tools?.mcpServers?.includes(id),
    );
    if (!additions.length) return undefined;
    const loaded = await deps.loadTools(slug, {
      ...original,
      tools: { ...original.tools, mcpServers: additions },
    });
    return loaded;
  };
}
