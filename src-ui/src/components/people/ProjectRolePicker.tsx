import type { ProjectMemberRole } from '@kontourai/station-contracts/project-membership';
import { Select } from '@kontourai/ui/react';
import { type ReactNode, useId } from 'react';
import {
  ChecklistGlyph,
  EditGlyph,
  MessageGlyph,
  PeopleGlyph,
} from '../icons/Glyph';
import {
  GRANTABLE_ROLES,
  type GrantableProjectRole,
  ROLE_NAMES,
} from './projectRoles';

/**
 * A labelled Project role select: `label` is the visible text around it.
 * Roles the acting member cannot grant stay listed but disabled, so the
 * reader sees the whole ladder and where they stop.
 */
export function ProjectRolePicker({
  label,
  value,
  onChange,
  canGrant,
  disabled,
  title,
  'aria-label': ariaLabel,
}: {
  label: ReactNode;
  value: GrantableProjectRole;
  onChange: (role: GrantableProjectRole) => void;
  canGrant: (role: ProjectMemberRole) => boolean;
  disabled?: boolean;
  title?: string;
  'aria-label'?: string;
}) {
  const id = useId();
  return (
    <label htmlFor={id}>
      {label}
      <Select
        id={id}
        aria-label={ariaLabel}
        disabled={disabled}
        title={title}
        value={value}
        onChange={(event) =>
          onChange(event.target.value as GrantableProjectRole)
        }
      >
        {GRANTABLE_ROLES.map((candidate) => (
          <option
            key={candidate}
            value={candidate}
            disabled={!canGrant(candidate)}
          >
            {ROLE_NAMES[candidate]}
          </option>
        ))}
      </Select>
    </label>
  );
}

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
