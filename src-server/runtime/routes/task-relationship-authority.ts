import type { ProjectConfig } from '@kontourai/station-contracts/project';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { TaskRelationshipRouteAdapters } from '../../routes/orchestration/task-relationships.js';
import type { EventStore } from '../../services/orchestration/event-store.js';
import type { OrchestrationService } from '../../services/orchestration/orchestration-service.js';
import type {
  AuthoredTaskGraph,
  NewTaskChat,
} from '../../services/projects/task-graph-service.js';
import type { TaskRelationshipAuthority } from '../../services/projects/task-relationship-state.js';

/** Compose request-local preparation with owner reads repeated under the graph lock. */
export function createTaskRelationshipAuthority(deps: {
  graph: AuthoredTaskGraph;
  projects(): readonly Pick<ProjectConfig, 'id' | 'slug' | 'createdAt'>[];
  sessions: Pick<
    OrchestrationService,
    | 'resolveConversationOpen'
    | 'currentConversationSessionId'
    | 'canUserReadConversation'
    | 'canUserReadSession'
  >;
  events?: Pick<
    EventStore,
    'conversationSessions' | 'conversationForSession' | 'latestEventByMethods'
  >;
  readAuthority(request: Request): SessionReadAuthority;
  current(request: Request): boolean;
  mayRead(request: Request, taskId: string): boolean;
  mayEdit(request: Request, taskId: string): boolean;
}): TaskRelationshipRouteAdapters & {
  /** The chat a new Task is made from, when it may be linked to that Task. */
  chatForNewTask(
    request: Request,
    sessionId: string,
    projectId: string,
  ): Promise<NewTaskChat | undefined>;
} {
  const canonical = (identity: string) => {
    const matches = deps
      .projects()
      .filter((p) => p.id === identity || p.slug === identity);
    return matches.length === 1 ? matches[0] : undefined;
  };
  /**
   * Whether a chat may be shown as a Task's: this reader can open it and all
   * of it belongs to the Task's Project. The answer is asked again each time.
   */
  const readableChat = async (
    id: string,
    project: Pick<ProjectConfig, 'id' | 'slug' | 'createdAt'>,
    reader: SessionReadAuthority,
  ): Promise<(() => boolean) | undefined> => {
    const opened = await deps.sessions.resolveConversationOpen(id, reader);
    if (
      opened?.status !== 'resolved' ||
      opened.conversation.id !== id ||
      opened.conversation.source !== 'runtime'
    )
      return undefined;
    const conversationProject =
      opened.conversation.projectSlug &&
      canonical(opened.conversation.projectSlug);
    if (
      !conversationProject ||
      conversationProject.id !== project.id ||
      conversationProject.createdAt !== project.createdAt
    )
      return undefined;
    const child = deps.sessions.currentConversationSessionId(id);
    if (!deps.events) return undefined;
    const links = deps.events.conversationSessions(id);
    const tail = links.at(-1);
    // Conversation open may describe the authorized predecessor of an
    // unstarted continuation. Only that exact reserved tail lacks scope metadata.
    const reservedChild =
      opened.currentSessionId !== child &&
      tail?.sessionId === child &&
      tail.predecessorSessionId === opened.currentSessionId;
    if (opened.currentSessionId !== child && !reservedChild) return undefined;
    const lineage = JSON.stringify(links);
    const ownership = () => {
      if (
        deps.events!.conversationForSession(id)?.conversationId &&
        deps.events!.conversationForSession(id)!.conversationId !== id
      )
        return false;
      const ids = deps
        .events!.conversationSessions(id)
        .map((link) => link.sessionId);
      if (!ids.length) ids.push(id);
      return ids.every((sessionId) => {
        const event = deps.events!.latestEventByMethods(sessionId, [
          'session.started',
          'session.configured',
        ]);
        if (reservedChild && sessionId === child) return !event;
        const payload = event?.payload;
        if (
          !payload ||
          (payload.method !== 'session.started' &&
            payload.method !== 'session.configured')
        )
          return false;
        const metadata = payload.metadata;
        if (Date.parse(payload.createdAt) < Date.parse(project.createdAt))
          return false;
        if (
          metadata?.localProjectId !== undefined &&
          metadata.localProjectId !== project.id
        )
          return false;
        const ref = metadata?.projectSlug;
        const owner = typeof ref === 'string' ? canonical(ref) : undefined;
        return (
          owner?.id === project.id && owner.createdAt === project.createdAt
        );
      });
    };
    return () =>
      deps.sessions.currentConversationSessionId(id) === child &&
      JSON.stringify(deps.events!.conversationSessions(id)) === lineage &&
      ownership() &&
      (reservedChild
        ? links.every(
            (link) =>
              link.sessionId === child ||
              deps.sessions.canUserReadSession(link.sessionId, reader),
          )
        : deps.sessions.canUserReadConversation(id, reader));
  };
  const requests = new WeakMap<Request, () => boolean>();
  return {
    isCurrent: (request) => requests.get(request)?.() === true,
    async chatForNewTask(request, sessionId, projectId) {
      const project = canonical(projectId);
      if (!project || !deps.current(request)) return undefined;
      const conversationId =
        deps.events?.conversationForSession(sessionId)?.conversationId ??
        sessionId;
      const readable = await readableChat(
        conversationId,
        project,
        deps.readAuthority(request),
      );
      return (
        readable && {
          conversationId,
          current: () => {
            const live = canonical(projectId);
            return (
              deps.current(request) &&
              live?.id === project.id &&
              live.createdAt === project.createdAt &&
              readable()
            );
          },
        }
      );
    },
    async authorityForRequest(request, conversationId, target) {
      if (!deps.current(request)) return undefined;
      const path = new URL(request.url).pathname.match(
        /^\/api\/tasks\/([^/]+)\//,
      );
      if (!path && !target) return undefined;
      const taskId = target?.taskId ?? decodeURIComponent(path![1]!);
      const task = deps.graph.readTask(taskId);
      const project = task && canonical(task.projectId);
      if (!task || !project) return undefined;
      const current = () => {
        if (request.signal.aborted || !deps.current(request)) return false;
        const live = deps.graph.readTask(taskId);
        const owner = live && canonical(live.projectId);
        return (
          live?.createdAt === task.createdAt &&
          owner?.id === project.id &&
          owner.createdAt === project.createdAt
        );
      };
      requests.set(request, current);
      const reader = deps.readAuthority(request);
      const chats = new Map<string, () => boolean>();
      const access: TaskRelationshipAuthority = {
        expectedProject: { id: project.id, createdAt: project.createdAt },
        canonicalProject: canonical,
        canReadTask: (target) => current() && deps.mayRead(request, target.id),
        canMutateTask: (target) =>
          current() && deps.mayEdit(request, target.id),
        canReadConversation: (id, owner) =>
          current() &&
          owner.id === project.id &&
          owner.createdAt === project.createdAt &&
          chats.get(id)?.() === true,
      };
      // Capture each visible target's own admission before asynchronous reader
      // preparation. A shared parent never confers visibility on its children.
      access.canReadTask(task);
      deps.graph.listTaskChildren(
        { taskId, taskCreatedAt: task.createdAt },
        access,
      );
      const candidates = new Set<string>(target?.conversationIds);
      if (conversationId) candidates.add(conversationId);
      else if (
        request.method === 'GET' &&
        // The history names a linked chat where this list would open it.
        /\/(?:work-chats|history)$/.test(new URL(request.url).pathname)
      ) {
        // Discovery only: collect stored targets without authorizing any of them.
        deps.graph.listTaskWorkChats(
          { taskId, taskCreatedAt: task.createdAt },
          {
            ...access,
            canReadConversation: (id) => {
              candidates.add(id);
              return false;
            },
          },
        );
      }
      for (const id of candidates) {
        const readable = await readableChat(id, project, reader);
        if (readable) chats.set(id, readable);
      }
      return current() ? access : undefined;
    },
  };
}
