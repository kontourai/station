/**
 * The Project membership rule for a principal Station resolved itself (a
 * session's recorded owner, a scheduled job's creator), never for a request.
 * Authority model v2 (RD-1, RD-7, RD-10), the same rule as the request-side
 * `accountMemberCaller`:
 *
 * - the operator passes every action, by the operator policy; so does history
 *   recorded under the retired device principal of a device bound to the
 *   operator (`isOperatorOwnerId`);
 * - every other person, account or not, holds exactly its active
 *   membership's actions, so a person sees no Project until added (RD-7);
 * - a remote Station holds nothing here: it runs only the work it was
 *   offered, through the delegation path;
 * - Station's own background work (`service:`) and a hosted tenant keep what
 *   they need to run: view and execute, never approve.
 *
 * The station-control dispatch scope checks a session's recorded owner with
 * it, and #5126 checks a Project job's creator with it before each run.
 */
import { isDeploymentAccountPrincipalId } from '../identity/deployment-authentication-service.js';
import {
  principalIsHuman,
  principalKind,
} from '../identity/principal-kinds.js';
import type { ProjectMembershipService } from './project-membership-service.js';

export type ProjectPrincipalAction = 'view' | 'execute' | 'approve';

export function createProjectPrincipalPermission(
  membership:
    | Pick<ProjectMembershipService, 'admissionsForResolvedPrincipal'>
    | undefined,
  options: { isOperatorOwnerId?: (principalId: string) => boolean } = {},
): (
  principalId: string,
  localProjectId: string,
  action: ProjectPrincipalAction,
) => boolean {
  return (principalId, localProjectId, action) => {
    const kind = principalKind(principalId);
    if (
      kind === 'operator' ||
      options.isOperatorOwnerId?.(principalId) === true
    )
      return true;
    if (kind === 'service' || kind === 'tenant') return action !== 'approve';
    if (
      !principalIsHuman(principalId) &&
      !isDeploymentAccountPrincipalId(principalId)
    )
      return false;
    if (!membership) return false;
    return membership
      .admissionsForResolvedPrincipal(principalId)
      .some(
        ({ scope, member }) =>
          scope.localProjectId === localProjectId &&
          member.status === 'active' &&
          member.actions.includes(action),
      );
  };
}

/**
 * #5126: whether a Project job's creator may still start its run. A run is a
 * Task the creator starts, so it needs `execute` in the Project, read from
 * current membership at each run.
 */
export function projectJobCreatorMayRun(
  permission: ReturnType<typeof createProjectPrincipalPermission>,
): (creatorId: string, localProjectId: string) => boolean {
  return (creatorId, localProjectId) =>
    permission(creatorId, localProjectId, 'execute');
}
