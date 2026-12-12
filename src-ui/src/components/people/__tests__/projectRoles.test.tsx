/** @vitest-environment jsdom */
import { PROJECT_MEMBER_ROLES } from '@kontourai/station-contracts/project-membership';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { ProjectRolePicker } from '../ProjectRolePicker';
import { canGrant, GRANTABLE_ROLES } from '../projectRoles';

/** A member holding exactly `role`'s actions, as the server reports them. */
const holding = (role: keyof typeof PROJECT_MEMBER_ROLES) => ({
  status: 'active' as const,
  actions: [...PROJECT_MEMBER_ROLES[role]],
});

afterEach(cleanup);

describe('canGrant (#3586)', () => {
  test('no acting member grants nothing', () => {
    for (const role of [...GRANTABLE_ROLES, 'owner'] as const)
      expect(canGrant(undefined, role)).toBe(false);
  });

  test('only active member managers can assign roles and ownership is separate', () => {
    const grantable = (actor: ReturnType<typeof holding>) =>
      [...GRANTABLE_ROLES, 'owner' as const].filter((role) =>
        canGrant(actor, role),
      );
    for (const role of ['viewer', 'commenter', 'contributor'] as const)
      expect(grantable(holding(role))).toEqual([]);
    for (const role of ['admin', 'owner'] as const)
      expect(grantable(holding(role))).toEqual([
        'viewer',
        'commenter',
        'contributor',
        'admin',
      ]);
    expect(canGrant({ ...holding('admin'), status: 'revoked' }, 'viewer')).toBe(
      false,
    );
  });
});

describe('ProjectRolePicker', () => {
  test('lists every grantable role and disables the ones the actor cannot grant', () => {
    const manager = {
      ...holding('admin'),
      actions: PROJECT_MEMBER_ROLES.admin.filter(
        (action) => action !== 'approve',
      ),
    };
    render(
      <ProjectRolePicker
        label="Role"
        value="viewer"
        onChange={() => {}}
        canGrant={(role) => canGrant(manager, role)}
      />,
    );
    const options = Array.from(
      (screen.getByLabelText('Role') as HTMLSelectElement).options,
    ).map((option) => [option.textContent, option.disabled]);
    expect(options).toEqual([
      ['Viewer', false],
      ['Commenter', false],
      ['Contributor', false],
      ['Project admin', true],
    ]);
  });
});
