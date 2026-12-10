import type { ProjectEffort } from '@kontourai/station-contracts/project';
import type {
  ProjectChatApprovalPosture,
  ProjectChatDefaultSelection,
} from '@kontourai/station-contracts/project-chat-defaults';
import type { ProjectConfig } from '../../contexts/ProjectsContext';

/**
 * What the workspace picker can hold. `'inherit'` is a FORM state, not a
 * stored one — the record spells "no choice here" by not carrying the field
 * at all (#2144 slice 2). The form needs a value for it because a `<select>`
 * has no absent, and `buildProjectSavePayload` turns it back into the `null`
 * the route drops the override on.
 *
 * Without this state the picker had no way to say "inherit": it seeded
 * `?? 'shared'`, so saving a RENAME on a project that had never chosen a
 * workspace mode wrote `'shared'` into it and pinned it away from the
 * Station default nobody had asked to leave.
 */
export type ProjectWorkspaceIsolationChoice = 'inherit' | 'shared' | 'worktree';

export type ProjectForm = Pick<
  ProjectConfig,
  | 'name'
  | 'icon'
  | 'iconDisabled'
  | 'description'
  | 'defaultAgent'
  | 'defaultModel'
  | 'defaultProviderId'
  | 'defaultEnvironment'
  | 'workingDirectory'
  | 'agents'
  | 'toolDefaults'
  | 'pullRequestWatch'
  | 'views'
> & {
  /** #5062: the Project brief. `''` is no goal / no instructions. */
  goal: string;
  instructions: string;
  rulesAdopted?: boolean;
  /** #5068: `'inherit'` is no Project setting (stored as absent). */
  coordinatorEffort: ProjectEffort | 'inherit';
  taskEffort: ProjectEffort | 'inherit';
  /** #5068: the Task model and its engine; `''` is none. */
  taskModel: string;
  taskProviderId: string;
  defaultWorkspaceIsolation: ProjectWorkspaceIsolationChoice;
  /** `fixed` is also what an absent stored value means. */
  defaultModelSelection: ProjectChatDefaultSelection;
  defaultApprovalModeSelection: ProjectChatDefaultSelection;
  /** `'inherit'`: the Project sets no approval mode (stored as absent). */
  defaultApprovalMode: ProjectChatApprovalPosture | 'inherit';
};

export type SetProjectField = <K extends keyof ProjectForm>(
  key: K,
  value: ProjectForm[K],
) => void;

export interface DocMeta {
  id: string;
  filename: string;
  chunkCount: number;
  createdAt: string;
}

export interface KnowledgeStatus {
  provider: string;
  documentCount: number;
  totalChunks: number;
  lastIndexed: string | null;
}
