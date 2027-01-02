/**
 * #6584: the canonical owners the Open Factory run service is composed from.
 * The runtime calls `createOpenFactoryRunRoutes` itself at the mount so the
 * pairing-scope leaf scan reads every leaf; this module supplies the ports.
 */

import type { TaskStatus } from '@kontourai/station-contracts/task-graph';
import type {
  factoryAgentResolver,
  LocalAgentResolver,
} from '../../services/open-factory/open-factory-agent-host.js';
import {
  createOpenFactoryGitReader,
  type OpenFactoryGitReader,
} from '../../services/open-factory/open-factory-git-snapshot.js';
import type { OpenFactoryProjectPort } from '../../services/open-factory/open-factory-run-preview.js';
import type {
  OpenFactoryRunService,
  OpenFactoryTaskPort,
} from '../../services/open-factory/open-factory-run-service.js';
import type { AuthoredTaskGraph } from '../../services/projects/task-graph-service.js';
import type { Logger } from '../../utils/logger.js';
import { expandTilde } from '../../utils/paths.js';

/** TaskGraph, as the run service uses it: idempotent create, read, status. */
export function openFactoryTaskPort(
  taskGraph: Pick<AuthoredTaskGraph, 'by' | 'readTaskView'>,
): OpenFactoryTaskPort {
  const record = (task: {
    id: string;
    createdAt: string;
    projectId: string;
    status: TaskStatus;
    title: string;
    description: string;
    agentId?: string;
    skillName?: string;
    workItemRef?: string;
  }) => ({
    id: task.id,
    createdAt: task.createdAt,
    projectId: task.projectId,
    status: task.status,
    title: task.title,
    description: task.description,
    agentId: task.agentId,
    skillName: task.skillName,
    workItemRef: task.workItemRef,
  });
  return {
    async createTaskIdempotent(
      input,
      namespace,
      operationId,
      startedBy,
      authorize,
    ) {
      return record(
        await taskGraph
          .by({ kind: 'person', person: { id: startedBy } })
          .createTaskIdempotent(
            input,
            namespace,
            operationId,
            undefined,
            authorize,
          ),
      );
    },
    readTask(taskId) {
      const task = taskGraph.readTaskView(taskId);
      return task ? record(task) : null;
    },
    async updateTaskStatus(taskId, status) {
      // The run moves its Task along; no person does.
      await taskGraph
        .by({ kind: 'station', reason: 'factory_run' })
        .updateTaskStatus(taskId, status);
    },
  };
}

/** Projects by id with their checkout folder, read per call. */
export function openFactoryProjectPort(projects: {
  listProjects(): ReadonlyArray<{
    id: string;
    slug: string;
    name: string;
    workingDirectory?: string;
  }>;
}): OpenFactoryProjectPort {
  return {
    find(projectId) {
      const project = projects
        .listProjects()
        .find((entry) => entry.id === projectId);
      if (!project) return undefined;
      return {
        id: project.id,
        slug: project.slug,
        name: project.name,
        ...(project.workingDirectory
          ? { checkoutRoot: expandTilde(project.workingDirectory) }
          : {}),
      };
    },
  };
}

export function composeOpenFactoryRunService(input: {
  homeDir: string;
  projects: Parameters<typeof openFactoryProjectPort>[0];
  taskGraph: Parameters<typeof openFactoryTaskPort>[0] &
    Pick<AuthoredTaskGraph, 'bindFactoryAdmission'>;
  enabled: () => boolean;
  logger: Pick<Logger, 'warn'>;
  git?: OpenFactoryGitReader;
  compute?: () => Parameters<typeof factoryAgentResolver>[0] | undefined;
  resolveAgent?: LocalAgentResolver;
  now?: () => Date;
}) {
  // Load the planner only on an admitted request. Concurrent first requests
  // must share one service and its run store, including after a restart.
  let service: OpenFactoryRunService | undefined;
  const load = async () => {
    if (service) return service;
    const { OpenFactoryRunService } = await import(
      '../../services/open-factory/open-factory-run-service.js'
    );
    service ??= new OpenFactoryRunService({
      homeDir: input.homeDir,
      git: input.git ?? createOpenFactoryGitReader(),
      projects: openFactoryProjectPort(input.projects),
      tasks: openFactoryTaskPort(input.taskGraph),
      resolveAgent:
        input.resolveAgent ??
        (async (project, choice) => {
          const sources = input.compute?.();
          if (!sources) return;
          const { factoryAgentResolver } = await import(
            '../../services/open-factory/open-factory-agent-host.js'
          );
          return factoryAgentResolver(sources)(project, choice);
        }),
      logger: input.logger,
      ...(input.now ? { now: input.now } : {}),
    });
    return service;
  };
  input.taskGraph.bindFactoryAdmission(async (task) =>
    (await load()).prepareTaskAdmission(task, input.enabled),
  );
  return load;
}
