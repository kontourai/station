import {
  GRANTABLE_PROJECT_ROLES,
  PROJECT_MEMBER_ROLES,
  type ProjectMemberRole,
  type ProjectMemberView,
} from '@kontourai/station-contracts/project-membership';

/** The Project roles a member or invitation can be given; ownership moves only by transfer. */
export const GRANTABLE_ROLES = GRANTABLE_PROJECT_ROLES;
export type GrantableProjectRole = (typeof GRANTABLE_ROLES)[number];

export const ROLE_NAMES: Record<ProjectMemberRole, string> = {
  viewer: 'Viewer',
  commenter: 'Commenter',
  contributor: 'Contributor',
  admin: 'Project admin',
  owner: 'Owner',
};

/** Describe the invitation in terms of what works in the guest browser. */
const publishedTasks = 'Can read all published Tasks in this Project.';
export const INVITATION_ACCESS: Record<GrantableProjectRole, string> = {
  viewer: `${publishedTasks} Cannot reply.`,
  commenter: `${publishedTasks} Replies need browser permission.`,
  contributor: `${publishedTasks} Adds editing and execution where supported. Guests can reply here, but cannot edit Tasks or run agents from this view.`,
  admin: `${publishedTasks} Can manage members with browser permission. This role cannot approve devices.`,
};

/** Mirror membership administration. Ownership changes only by transfer. */
export function canGrant(
  actor: Pick<ProjectMemberView, 'actions' | 'status'> | undefined,
  candidate: ProjectMemberRole,
): boolean {
  return (
    candidate !== 'owner' &&
    actor?.status === 'active' &&
    actor.actions.includes('manage-members') &&
    PROJECT_MEMBER_ROLES[candidate].every((action) =>
      actor.actions.includes(action),
    )
  );
}
