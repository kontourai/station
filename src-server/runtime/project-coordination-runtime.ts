import {
  type ProjectConfig,
  projectLegacyRulesResolved,
} from '@kontourai/station-contracts/project';
import type { KnowledgeService } from '../services/knowledge/knowledge-service.js';
import { ProjectMemoryStore } from '../services/projects/project-memory-store.js';
import {
  createProjectSessionContextSource,
  type ProjectSessionContextSource,
} from '../services/projects/project-session-context-source.js';

export interface ProjectCoordinationRuntime {
  memory: ProjectMemoryStore;
  sessionContext: ProjectSessionContextSource;
}

export interface ProjectCoordinationRuntimeDeps {
  projectHomeDir: string;
  getProject(slug: string): ProjectConfig | undefined;
  knowledge: Pick<KnowledgeService, 'setLegacyRulesResolved'>;
}

export function composeProjectCoordinationRuntime(
  deps: ProjectCoordinationRuntimeDeps,
): ProjectCoordinationRuntime {
  const memory = new ProjectMemoryStore(deps.projectHomeDir);
  deps.knowledge.setLegacyRulesResolved((slug) => {
    const project = deps.getProject(slug);
    return project ? projectLegacyRulesResolved(project) : false;
  });
  return {
    memory,
    sessionContext: createProjectSessionContextSource({
      getProject: deps.getProject,
      memory,
    }),
  };
}
