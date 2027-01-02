import type { ProjectConfig } from '@kontourai/station-contracts/project';
import type {
  TaskRecord,
  TaskWorkChatPresentation,
} from '@kontourai/station-contracts/task-graph';
import type { TaskRelationshipRouteAdapters } from '../../routes/orchestration/task-relationships.js';
import type { EventStore } from '../../services/orchestration/event-store.js';
import type { AuthoredTaskGraph } from '../../services/projects/task-graph-service.js';
import { TaskRelationshipError } from '../../services/projects/task-relationship-state.js';
import type { TaskRoomWorkModule } from '../../services/projects/task-room-work-module.js';

/** Batches discovery, then prepares and rechecks each exact relationship's reader. */
export function createTaskInboxProjection(deps: {
  graph: AuthoredTaskGraph;
  projects(): readonly Pick<ProjectConfig, 'id' | 'slug' | 'createdAt'>[];
  relationships: TaskRelationshipRouteAdapters;
  work: TaskRoomWorkModule;
  events: Pick<
    EventStore,
    'readProjectTaskRoomExecutionBinding' | 'conversationForSession'
  >;
  /** Whether this request may be told that it sees every chat of a Task. */
  isOperator(request: Request): boolean;
}) {
  return async (request: Request, tasks: readonly TaskRecord[]) => {
    const discover = async () => {
      const projects = deps.projects();
      const scopes = tasks.flatMap((task) => {
        const matches = projects.filter(
          (project) =>
            project.id === task.projectId || project.slug === task.projectId,
        );
        return matches.length === 1
          ? [
              {
                taskId: task.id,
                taskCreatedAt: task.createdAt,
                roomProjectId: task.projectId,
                projectId: matches[0]!.id,
              },
            ]
          : [];
      });
      const requests = await deps.work.readPublicationRequestsForTasks({
        tasks: scopes,
        readBinding: (id) =>
          deps.events.readProjectTaskRoomExecutionBinding(id),
      });
      const candidates = new Map(
        tasks.map((task) => [
          task.id,
          { ids: new Set<string>(), dispatched: new Set<string>() },
        ]),
      );
      const taskById = new Map(tasks.map((task) => [task.id, task]));
      const conversation = (sessionId: string) =>
        deps.events.conversationForSession(sessionId)?.conversationId ??
        sessionId;
      for (const task of tasks) {
        if (task.sessionId)
          candidates.get(task.id)!.ids.add(conversation(task.sessionId));
      }
      for (const record of requests) {
        const candidate = candidates.get(record.taskId);
        const id = conversation(record.sessionId);
        candidate?.ids.add(id);
        if (record.state === 'dispatched') candidate?.dispatched.add(id);
      }
      for (const link of deps.graph.listTaskWorkChatCandidates()) {
        if (
          taskById.get(link.task.taskId)?.createdAt === link.task.taskCreatedAt
        )
          candidates.get(link.task.taskId)?.ids.add(link.conversationId);
      }
      return candidates;
    };
    const candidates = await discover();
    const prepared = [];
    for (const task of tasks) {
      const { ids, dispatched } = candidates.get(task.id)!;
      const conversationIds = [...ids];
      if (!conversationIds.length) continue;
      try {
        const access = await deps.relationships.authorityForRequest(
          request,
          undefined,
          { taskId: task.id, conversationIds },
        );
        if (access)
          prepared.push({ task, conversationIds, dispatched, access });
      } catch (error) {
        // Admission can disappear after discovery. Omit that Task's chats,
        // while preserving failures that indicate a broken store or adapter.
        if (
          !(error instanceof TaskRelationshipError) ||
          error.code !== 'unavailable'
        )
          throw error;
      }
    }
    const currentCandidates = await discover();
    const result = new Map<string, TaskWorkChatPresentation>();
    const operator = deps.isOperator(request);
    if (operator)
      for (const task of tasks)
        if (
          !candidates.get(task.id)!.ids.size &&
          !currentCandidates.get(task.id)!.ids.size
        )
          result.set(task.id, {
            workChatConversationIds: [],
            allWorkChatsReadable: true,
          });
    for (const { task, conversationIds, dispatched, access } of prepared) {
      const live = deps.graph.readTask(task.id);
      const project = live && access.canonicalProject(live.projectId);
      if (
        !live ||
        live.createdAt !== task.createdAt ||
        !project ||
        project.id !== access.expectedProject.id ||
        project.createdAt !== access.expectedProject.createdAt ||
        !access.canReadTask(live)
      )
        continue;
      const current = currentCandidates.get(task.id)!;
      const workChatConversationIds = conversationIds.filter(
        (id) => current.ids.has(id) && access.canReadConversation(id, project),
      );
      // A manual link can outlive the request. Recheck both facts separately.
      const hasDispatchedRoomRequest = workChatConversationIds.some(
        (id) => dispatched.has(id) && current.dispatched.has(id),
      );
      result.set(task.id, {
        workChatConversationIds,
        ...(hasDispatchedRoomRequest ? { hasDispatchedRoomRequest: true } : {}),
        ...(operator && workChatConversationIds.length === current.ids.size
          ? { allWorkChatsReadable: true }
          : {}),
      });
    }
    return result;
  };
}
