import type { ProjectMemberRole } from '@kontourai/station-contracts/project-membership';
import { useId } from 'react';
import {
  ChecklistGlyph,
  EditGlyph,
  LockGlyph,
  MessageGlyph,
  PeopleGlyph,
  ShieldGlyph,
} from '../icons/Glyph';
import {
  GRANTABLE_ROLES,
  type GrantableProjectRole,
  ROLE_NAMES,
} from './projectRoles';
import './InvitationAccess.css';

const icons = {
  viewer: ChecklistGlyph,
  commenter: MessageGlyph,
  contributor: EditGlyph,
  admin: PeopleGlyph,
};

export function TaskInvitationRoles({
  role,
  onChange,
  canGrant,
  disabled,
}: {
  role: GrantableProjectRole;
  onChange(role: GrantableProjectRole): void;
  canGrant(role: ProjectMemberRole): boolean;
  disabled: boolean;
}) {
  const name = useId();
  return (
    <fieldset className="invitation-roles" disabled={disabled}>
      <legend>Project role</legend>
      <div>
        {GRANTABLE_ROLES.map((candidate) => {
          const Icon = icons[candidate];
          return (
            <label key={candidate}>
              <input
                type="radio"
                name={name}
                value={candidate}
                checked={candidate === role}
                disabled={!canGrant(candidate)}
                onChange={() => onChange(candidate)}
              />
              <Icon />
              {ROLE_NAMES[candidate]}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Keep the same scope visible to the sender and the person accepting. */
export function InvitationAccess({ role }: { role: GrantableProjectRole }) {
  return (
    <div className="invitation-access" role="status">
      <span>
        <ChecklistGlyph />
        Read all published Tasks in this Project
      </span>
      <span>
        <PeopleGlyph />
        Read messages and files in Project rooms and view shared layouts
      </span>
      {role === 'viewer' ? (
        <span>
          <LockGlyph />
          Read-only
        </span>
      ) : (
        <span>
          <MessageGlyph />
          Reply with browser permission
        </span>
      )}
      {(role === 'contributor' || role === 'admin') && (
        <span>
          <EditGlyph />
          Edit shared work. Agent requests need separate compute access.
        </span>
      )}
      {role === 'admin' && (
        <span>
          <ShieldGlyph />
          Manage members and shared layouts. Project approvals exclude Device
          approval.
        </span>
      )}
    </div>
  );
}
