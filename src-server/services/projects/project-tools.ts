import type { AgentSpec } from '@kontourai/station-contracts/agent';
import {
  isProjectKnowledgeRoot,
  type KnowledgeStoreProvider,
  MARKDOWN_FOLDER_ADAPTER_ID,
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

type ProjectSources = Pick<KnowledgeStoreProvider, 'listRoots'> &
  Partial<Pick<KnowledgeStoreProvider, 'listAdapters'>>;

/** A disabled folder stays registered for reconnection. Only its live
 * descriptor can tell us whether it should activate Project tools now. */
export async function hasProjectKnowledgeStore(
  projectId: string,
  knowledge: ProjectSources,
): Promise<boolean> {
  const roots = await knowledge.listRoots();
  const folder = knowledge
    .listAdapters?.()
    .find((adapter) => adapter.id === MARKDOWN_FOLDER_ADAPTER_ID);
  return roots.some((root) => {
    if (!isProjectKnowledgeRoot(root, projectId)) return false;
    if (root.adapterId !== MARKDOWN_FOLDER_ADAPTER_ID) return true;
    if (!folder?.validateRegistration) return false;
    try {
      folder.validateRegistration(root);
      return true;
    } catch {
      return false;
    }
  });
}

export async function resolveProjectMcpServers(
  project: ProjectConfig,
  knowledge: ProjectSources,
  home: string,
): Promise<string[]> {
  return projectMcpServers(
    project,
    (await hasProjectKnowledgeStore(project.id, knowledge)) ||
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
