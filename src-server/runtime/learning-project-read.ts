import {
  isOperatorPrincipal,
  principalIsHuman,
} from '../services/identity/principal-kinds.js';
import type { ProjectMembershipService } from '../services/projects/project-membership-service.js';

/**
 * v2 (RD-7): whether a learning review may read a Project's sources for an
 * actor. The operator (or history recorded under a device bound to them)
 * reads every Project; any other person is held to their Project role,
 * however they signed in; another Station or a service reads none.
 */
export function learningMayReadProject(
  projectId: string,
  actorId: string,
  deps: {
    readonly isOperatorOwnedPrincipalId: (principalId: string) => boolean;
    readonly membership:
      | Pick<ProjectMembershipService, 'admissionsForResolvedPrincipal'>
      | undefined;
  },
): boolean {
  if (isOperatorPrincipal(actorId) || deps.isOperatorOwnedPrincipalId(actorId))
    return true;
  return (
    principalIsHuman(actorId) &&
    (deps.membership
      ?.admissionsForResolvedPrincipal(actorId)
      .some(
        (entry) =>
          entry.scope.localProjectId === projectId &&
          entry.member.status === 'active' &&
          entry.member.actions.includes('view'),
      ) ??
      false)
  );
}
