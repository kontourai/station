import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { createTaskRoutes } from '../../routes/orchestration/tasks.js';
import { projectSlugFor } from '../../services/projects/project-local-id.js';
import type { ReadableTask } from '../../services/projects/waiting-tasks.js';

type TaskRouteOptions = NonNullable<Parameters<typeof createTaskRoutes>[1]>;
export type TaskQuestionPreparation = NonNullable<
  TaskRouteOptions['prepareQuestionInbox']
>;
export type TaskQuestionCounts = NonNullable<
  TaskRouteOptions['openQuestionCounts']
>;

/**
 * The live Tasks one request may read, with their open questions counted the
 * way the Tasks list counts them. Finished Tasks need nobody, so they are not
 * read any further.
 */
export function readableTasks(deps: {
  tasks: () => readonly TaskRecord[];
  mayRead: (request: Request, taskId: string) => boolean;
  projects: () => readonly { id: string; slug: string }[];
  prepareQuestions: TaskQuestionPreparation;
  countQuestions: TaskQuestionCounts;
}): (request: Request) => Promise<ReadableTask[]> {
  const openQuestions = async (
    request: Request,
    tasks: readonly TaskRecord[],
  ) => {
    try {
      const mayAnswer = await deps.prepareQuestions(request);
      const byId = new Map(tasks.map((task) => [task.id, task]));
      return deps.countQuestions(
        tasks,
        mayAnswer &&
          ((taskId, mark) => {
            const task = byId.get(taskId);
            return task !== undefined && mayAnswer(task, mark);
          }),
      );
    } catch {
      // Blocked Tasks and reviews are recorded on the Task and still list.
      return undefined;
    }
  };
  return async (request) => {
    const tasks = deps
      .tasks()
      .filter(
        (task) =>
          task.status !== 'done' &&
          task.status !== 'canceled' &&
          deps.mayRead(request, task.id),
      );
    if (tasks.length === 0) return [];
    const questions = await openQuestions(request, tasks);
    const projects = deps.projects();
    const listed = { listProjects: () => projects };
    return tasks.map((task) => {
      const openQuestionCount = questions?.get(task.id);
      const projectSlug = projectSlugFor(listed, task.projectId);
      return {
        ...task,
        ...(openQuestionCount ? { openQuestionCount } : {}),
        ...(projectSlug ? { projectSlug } : {}),
      };
    });
  };
}
