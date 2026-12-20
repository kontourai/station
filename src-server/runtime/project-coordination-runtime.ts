import {
  type ProjectConfig,
  projectLegacyRulesResolved,
} from '@kontourai/station-contracts/project';
import type { FeaturePreviewSelector } from '../services/feature-previews/feature-preview-registry.js';
import type { KnowledgeService } from '../services/knowledge/knowledge-service.js';
import { ProjectMemoryStore } from '../services/projects/project-memory-store.js';
import {
  createProjectSessionContextSource,
  type ProjectSessionContextSource,
} from '../services/projects/project-session-context-source.js';

export interface ProjectCoordinationRuntime {
  preview: FeaturePreviewSelector;
  enabled(): boolean;
  memory: ProjectMemoryStore;
  sessionContext: ProjectSessionContextSource;
}

export interface ProjectCoordinationRuntimeDeps {
  /** The `project-coordination` preview, bound by the runtime. */
  preview: FeaturePreviewSelector;
  projectHomeDir: string;
  getProject(slug: string): ProjectConfig | undefined;
  knowledge: Pick<KnowledgeService, 'setLegacyRulesResolved'>;
}

export function composeProjectCoordinationRuntime(
  deps: ProjectCoordinationRuntimeDeps,
): ProjectCoordinationRuntime {
  const preview = deps.preview;
  const enabled = () =>
    preview.select({ enabled: () => true, disabled: () => false });
  const memory = new ProjectMemoryStore(deps.projectHomeDir);
  deps.knowledge.setLegacyRulesResolved((slug) => {
    const project = deps.getProject(slug);
    return project ? projectLegacyRulesResolved(project) : false;
  });
  return {
    preview,
    enabled,
    memory,
    sessionContext: createProjectSessionContextSource({
      getProject: deps.getProject,
      memory,
      memoryEnabled: enabled,
    }),
  };
}
