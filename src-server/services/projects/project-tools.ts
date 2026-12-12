import type { AgentSpec } from '@kontourai/station-contracts/agent';
import {
  isProjectKnowledgeRoot,
  type KnowledgeStoreProvider,
} from '@kontourai/station-contracts/knowledge-store';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { hasProjectS3Sources } from './project-s3-sources.js';

export function projectMcpServers(
  project: Pick<ProjectConfig, 'toolDefaults'>,
  hasKnowledgeStore: boolean,
): string[] {
  return [
    ...new Set([
      ...(project.toolDefaults?.mcpServers ?? []).filter(
        (id) =>
          id !== 'station-control' &&
          (id !== 'station-knowledge' ||
            project.toolDefaults?.knowledge !== false),
      ),
      ...(hasKnowledgeStore && project.toolDefaults?.knowledge !== false
        ? ['station-knowledge']
        : []),
    ]),
  ];
}

export async function resolveProjectMcpServers(
  project: ProjectConfig,
  knowledge: Pick<KnowledgeStoreProvider, 'listRoots'>,
  home: string,
): Promise<string[]> {
  const roots = await knowledge.listRoots();
  return projectMcpServers(
    project,
    roots.some((root) => isProjectKnowledgeRoot(root, project.id)) ||
      hasProjectS3Sources(home, project.id),
  );
}

/** Project defaults add delivery; the Agent's selected tools and approval policy stay authoritative. */
export function withProjectToolDefaults(
  spec: AgentSpec,
  servers: readonly string[],
): AgentSpec {
  const additions = servers.filter((id) => id !== 'station-control');
  if (!additions.length) return spec;
  return {
    ...spec,
    tools: {
      ...spec.tools,
      ...(spec.tools?.mcpServers === undefined &&
      spec.tools?.mcpMode === undefined
        ? { mcpMode: 'add' as const }
        : {}),
      mcpServers: [
        ...new Set([...(spec.tools?.mcpServers ?? []), ...additions]),
      ],
    },
  };
}
