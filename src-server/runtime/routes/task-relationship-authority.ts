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

/** Why: it names another Project or none, or it changed while it was read. */
type LeftOut = 'project' | 'changed';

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
    | 'conversationSessions'
    | 'conversationForSession'
    | 'latestEventByMethods'
    | 'readSessionProjectNames'
  >;
  /** Notes a chat of a Task that is left out for somebody who may open it. */
  warn?(message: string, details: Record<string, unknown>): void;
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
  // A list that drops a chat without a word looks like a Task without work.
  // The list is read every few seconds, so each one is noted once.
  const noted = new Set<string>();
  const noteLeftOut =
    (taskId: string, conversationId: string) => (reason: LeftOut) => {
      const key = JSON.stringify([taskId, conversationId, reason]);
      if (noted.has(key) || noted.size >= 1_000) return;
      noted.add(key);
      deps.warn?.(
        'A chat is left out of its Task for a reader who may open it',
        {
          taskId,
          conversationId,
          reason,
        },
      );
    };
  /**
   * Whether everything a Session ever said about its Project names this one,
   * and it did name it. A Session that also ran in another Project holds that
   * Project's messages. That also keeps out a chat followed from a terminal
   * whose folder was given to this Project after it had counted for another.
   */
  const ownedBy = (
    sessionId: string,
    project: Pick<ProjectConfig, 'id' | 'createdAt'>,
  ) => {
    const names = deps.events!.readSessionProjectNames(sessionId) ?? [];
    const last = names.at(-1);
    // The newest word on a followed chat can be that it has no Project, or that
    // several fit. One it names after that counts again.
    if (!last?.projectSlug && !last?.localProjectId) return false;
    return (
      names.some(({ projectSlug }) => projectSlug !== undefined) &&
      names.every(({ projectSlug, localProjectId, firstSaidAt }) => {
        if (projectSlug === undefined && localProjectId === undefined)
          return true;
        if (localProjectId !== undefined && localProjectId !== project.id)
          return false;
        // Older than the Project: it named one that had the address before.
        if (!(Date.parse(firstSaidAt) >= Date.parse(project.createdAt)))
          return false;
        if (projectSlug === undefined) return true;
        const owner = canonical(projectSlug);
        return (
          owner?.id === project.id && owner.createdAt === project.createdAt
        );
      })
    );
  };
  /**
   * Whether a chat may be shown as a Task's: this reader can open it and all
   * of it belongs to the Task's Project. The answer is asked again each time.
   * `leftOut` hears why not, when the reader could open it.
   */
  const readableChat = async (
    id: string,
    project: Pick<ProjectConfig, 'id' | 'slug' | 'createdAt'>,
    reader: SessionReadAuthority,
    leftOut: (reason: LeftOut) => void = () => {},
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
    ) {
      leftOut('project');
      return undefined;
    }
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
    if (opened.currentSessionId !== child && !reservedChild) {
      leftOut('changed');
      return undefined;
    }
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
        if (reservedChild && sessionId === child)
          return !deps.events!.latestEventByMethods(sessionId, [
            'session.started',
            'session.configured',
          ]);
        return ownedBy(sessionId, project);
      });
    };
    const owned = () => {
      const all = ownership();
      if (!all) leftOut('project');
      return all;
    };
    return () =>
      deps.sessions.currentConversationSessionId(id) === child &&
      JSON.stringify(deps.events!.conversationSessions(id)) === lineage &&
      owned() &&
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
        const readable = await readableChat(
          id,
          project,
          reader,
          // Only a chat known to be this Task's, not one somebody tries to add.
          target?.conversationIds.includes(id)
            ? noteLeftOut(taskId, id)
            : undefined,
        );
        if (readable) chats.set(id, readable);
      }
      return current() ? access : undefined;
    },
  };
}
