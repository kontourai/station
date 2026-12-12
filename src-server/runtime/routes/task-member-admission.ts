import { isDeepStrictEqual } from 'node:util';
import type {
  ProjectMemberAction,
  ProjectMembershipScope,
  ProjectMemberView,
} from '@kontourai/station-contracts/project-membership';
import type { ProjectSharedTaskAdmission } from '../../services/projects/project-shared-task-store.js';
import {
  inspectSharedAgentConfiguration,
  type SharedAgentSelection,
} from '../../services/projects/task-room-shared-agent.js';

export type TaskRoomAdmissionCapability =
  | 'discover'
  | 'history-read'
  | 'message-write'
  | 'edit-plan';

export function taskRoomMemberAction(
  capability: TaskRoomAdmissionCapability | 'shared-work' | 'other',
): ProjectMemberAction | undefined {
  switch (capability) {
    case 'discover':
    case 'history-read':
      return 'view';
    case 'message-write':
      return 'discuss';
    case 'shared-work':
      return 'execute';
    case 'edit-plan':
      return 'edit';
    default:
      return undefined;
  }
}

/** Compose a Task's current share with the resolved person's Project membership. */
export function createTaskMemberAdmission(deps: {
  task(id: string): { projectId: string; createdAt: string } | null;
  share(id: string): ProjectSharedTaskAdmission | undefined;
  projects(): readonly { id: string; slug: string }[];
  portableId(slug: string): string | undefined;
  admissions(id: string): readonly {
    scope: ProjectMembershipScope;
    member: ProjectMemberView;
  }[];
  principalId(request: Request): string | undefined;
}) {
  const requestShares = new WeakMap<Request, Map<string, string | undefined>>();
  function admitPrincipal(
    principalId: string,
    taskId: string,
    action: ProjectMemberAction,
    shares: Map<string, string | undefined>,
  ) {
    const task = deps.task(taskId);
    const share = deps.share(taskId);
    if (!shares.has(taskId)) shares.set(taskId, share?.shareId);
    if (
      !task ||
      !share ||
      share.taskId !== taskId ||
      share.taskCreatedAt !== task.createdAt ||
      shares.get(taskId) !== share.shareId
    )
      return undefined;
    const projects = deps
      .projects()
      .filter(
        (project) =>
          project.id === task.projectId || project.slug === task.projectId,
      );
    if (
      projects.length !== 1 ||
      projects[0]!.id !== share.scope.localProjectId ||
      projects[0]!.slug !== share.scope.localProjectSlug ||
      deps.portableId(share.scope.localProjectSlug) !==
        share.scope.portableProjectId
    )
      return undefined;
    const admission = deps
      .admissions(principalId)
      .find(
        ({ scope, member }) =>
          member.principal.id === principalId &&
          isDeepStrictEqual(scope, share.scope) &&
          member.status === 'active' &&
          member.actions.includes(action),
      );
    return (
      admission && {
        ...admission,
        shareId: share.shareId,
        taskCreatedAt: task.createdAt,
      }
    );
  }
  function admit(
    request: Request,
    taskId: string,
    action: ProjectMemberAction | undefined,
  ) {
    if (!action) return undefined;
    const principalId = deps.principalId(request);
    if (!principalId) return undefined;
    let shares = requestShares.get(request);
    if (!shares) {
      shares = new Map();
      requestShares.set(request, shares);
    }
    return admitPrincipal(principalId, taskId, action, shares);
  }
  return {
    admitPrincipal,
    async inspectSharedAgent(
      request: Request,
      sources: Parameters<typeof inspectSharedAgentConfiguration>[0] & {
        // Authentication owns classification. A continuation needs an
        // independently revocable grant which this path cannot recover.
        captureStanding(request: Request):
          | {
              kind:
                | 'provider-session'
                | 'local-account-device'
                | 'application-continuation';
              principalId: string;
              current(): boolean;
            }
          | undefined;
      },
      selection: SharedAgentSelection,
    ) {
      const expected = structuredClone(selection);
      let standing: ReturnType<typeof sources.captureStanding>;
      try {
        standing = sources.captureStanding(request);
      } catch {
        return undefined;
      }
      if (
        !standing ||
        (standing.kind !== 'provider-session' &&
          standing.kind !== 'local-account-device') ||
        standing.principalId !== expected.expectedActorId
      )
        return undefined;
      return inspectSharedAgentConfiguration(sources, expected, () => {
        if (request.signal.aborted || standing.current() !== true)
          return undefined;
        const admitted = admit(
          request,
          expected.taskId,
          taskRoomMemberAction('shared-work'),
        );
        if (
          !admitted ||
          admitted.member.principal.id !== expected.expectedActorId ||
          admitted.shareId !== expected.shareId ||
          admitted.taskCreatedAt !== expected.taskCreatedAt ||
          !isDeepStrictEqual(admitted.scope, expected.scope)
        )
          return undefined;
        return admitted.member;
      });
    },
    admit,
  };
}
