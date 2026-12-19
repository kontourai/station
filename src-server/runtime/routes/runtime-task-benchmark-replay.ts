/**
 * #6583: the runtime composition of Task benchmark replay. The routes and
 * runner are generic over their owners; this module hands them the
 * runtime's own: the Task graph, the Project list, the one worktree
 * provisioner, the execution-workspace binding and the orchestration
 * service, plus the in-person and Task access checks `runtime-routes.ts`
 * owns. Personal mode only; the caller mounts it only there.
 */
import type { EngineId } from '@kontourai/station-contracts/provider';
import { isAcpFamilyEngine } from '@kontourai/station-contracts/provider';
import type { TaskBenchmarkReplayEngineOption } from '@kontourai/station-contracts/task-benchmark-replay';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import type { TaskBenchmarkReplayRouteDeps } from '../../routes/orchestration/task-benchmark-replay-routes.js';
import { TaskBenchmarkReplayRunner } from '../../services/benchmarks/task-benchmark-replay-runner.js';
import { TaskBenchmarkReplayStore } from '../../services/benchmarks/task-benchmark-replay-store.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { approvalKnobSupported } from '../../services/orchestration/approval-posture.js';
import { captureExecutionWorkspaceBinding } from '../../services/orchestration/execution-workspace-binding.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import type { TaskGraphService } from '../../services/projects/task-graph-service.js';
import { WorktreeProvisioningService } from '../../services/projects/worktree-provisioning-service.js';
import { expandTilde } from '../../utils/paths.js';

/**
 * The engines an arm may use, read now. An engine that cannot apply an arm's
 * approval mode, an ACP-family engine (its connection, not Station, decides
 * its folder and approvals), or one missing a required prerequisite is
 * listed as unavailable with the reason, and never offered.
 */
export async function listTaskBenchmarkReplayEngines(
  orchestration: Pick<
    OrchestrationService,
    'listProviders' | 'getProviderModels'
  >,
): Promise<TaskBenchmarkReplayEngineOption[]> {
  const providers = await orchestration.listProviders(
    INTERNAL_SESSION_READ_SCOPE,
  );
  return Promise.all(
    providers.map(
      async ({
        provider,
        prerequisites,
      }): Promise<TaskBenchmarkReplayEngineOption> => {
        if (isAcpFamilyEngine(provider))
          return {
            engine: provider,
            models: [],
            unavailable: 'unsupported-engine',
          };
        if (
          prerequisites.some(
            (entry) =>
              entry.category === 'required' && entry.status !== 'installed',
          )
        )
          return { engine: provider, models: [], unavailable: 'prerequisites' };
        if (!approvalKnobSupported(provider as EngineId))
          return {
            engine: provider,
            models: [],
            unavailable: 'approval-mode-unsupported',
          };
        const models = (await orchestration.getProviderModels(provider)).map(
          (model) => ({ id: model.id, name: model.name }),
        );
        return models.length
          ? { engine: provider, models }
          : { engine: provider, models, unavailable: 'no-models' };
      },
    ),
  );
}

/** The routes' dependencies, from the runtime's own owners. */
export function composeTaskBenchmarkReplayRouteDeps(input: {
  casePreview: FeaturePreviewSelector;
  runPreview: FeaturePreviewSelector;
  homeDir: string;
  taskGraphService: Pick<TaskGraphService, 'readTaskView' | 'readTaskWorktree'>;
  projectService: {
    listProjects(): Array<{ id: string; slug: string }>;
    getProject(slug: string): { workingDirectory?: string };
  };
  orchestrationService: OrchestrationService;
  worktreeProvisioning?: WorktreeProvisioningService;
  inPersonPrincipal(request: Request): string | undefined;
  authorizeTask(
    request: Request,
    principalId: string,
    task: TaskRecord,
  ): boolean;
  principalMayRun(principalId: string, task: TaskRecord): boolean;
  logger?: { warn(message: string, meta?: Record<string, unknown>): void };
}): TaskBenchmarkReplayRouteDeps {
  const store = new TaskBenchmarkReplayStore(input.homeDir);
  const runner = new TaskBenchmarkReplayRunner({
    store,
    worktrees: input.worktreeProvisioning ?? new WorktreeProvisioningService(),
    captureBinding: captureExecutionWorkspaceBinding,
    orchestration: input.orchestrationService,
    ...(input.logger ? { logger: input.logger } : {}),
  });
  return {
    casePreview: input.casePreview,
    runPreview: input.runPreview,
    inPersonPrincipal: input.inPersonPrincipal,
    authorizeTask: input.authorizeTask,
    principalMayRun: input.principalMayRun,
    readTask: (taskId) => input.taskGraphService.readTaskView(taskId),
    readTaskWorktree: (task) =>
      input.taskGraphService.readTaskWorktree(task.id),
    readProject: (task) => {
      const entry = input.projectService
        .listProjects()
        .find(
          (project) =>
            project.id === task.projectId || project.slug === task.projectId,
        );
      if (!entry) return undefined;
      try {
        const directory = input.projectService.getProject(
          entry.slug,
        ).workingDirectory;
        return directory
          ? { slug: entry.slug, directory: expandTilde(directory) }
          : undefined;
      } catch {
        return undefined;
      }
    },
    listEngines: () =>
      listTaskBenchmarkReplayEngines(input.orchestrationService),
    store,
    runner,
    ...(input.logger ? { logger: input.logger } : {}),
  };
}
