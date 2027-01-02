/**
 * Authority model v2 (RD-1, RD-7, RD-10): the Project rule for a principal
 * Station resolved itself (a session's recorded owner, a scheduled job's
 * creator). It is the background half of the request rule
 * (`accountMemberCaller`), whose route-level matrix is
 * `runtime-routes-principal-authority.test.ts`; the station-control dispatch
 * scope and the Project job runner read only this function, so its answers
 * are pinned here directly.
 */
import { describe, expect, test } from 'vitest';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { createProjectPrincipalPermission } from '../project-principal-permission.js';

const PROJECT = 'project-local-id';
const PERSON = 'human:tailscale-serve:person@example.test';
const ACCOUNT = 'human:deployment:0123abcd';
const LEGACY_DEVICE = 'human:device:0f1e2d3c';

const membership = {
  admissionsForResolvedPrincipal: (principalId: string) =>
    principalId === PERSON || principalId === ACCOUNT
      ? [
          {
            scope: {
              stationId: 'station',
              localProjectId: PROJECT,
              localProjectSlug: 'project',
              portableProjectId: 'portable',
            },
            member: {
              status: 'active' as const,
              actions: ['view', 'execute'] as const,
            },
          },
        ]
      : [],
} as unknown as Parameters<typeof createProjectPrincipalPermission>[0];

describe('createProjectPrincipalPermission (v2)', () => {
  const may = createProjectPrincipalPermission(membership, {
    isOperatorOwnerId: (id) => id === LEGACY_DEVICE,
  });

  test('the operator, and history of a device bound to the operator, pass every action', () => {
    for (const id of [LOCAL_OPERATOR_PRINCIPAL_ID, LEGACY_DEVICE])
      for (const action of ['view', 'execute', 'approve'] as const)
        expect(may(id, PROJECT, action), `${id} ${action}`).toBe(true);
  });

  test('a person is held to their membership, account or not (inverted: no operator rules)', () => {
    expect(may(PERSON, PROJECT, 'view')).toBe(true);
    expect(may(PERSON, PROJECT, 'approve')).toBe(false);
    expect(may(PERSON, 'another-project', 'view')).toBe(false);
    expect(
      may('human:tailscale-serve:stranger@example.test', PROJECT, 'view'),
    ).toBe(false);
    expect(may(ACCOUNT, PROJECT, 'execute')).toBe(true);
  });

  test('a remote Station holds no Project action', () => {
    for (const action of ['view', 'execute', 'approve'] as const)
      expect(may('station:peer-device', PROJECT, action)).toBe(false);
  });

  test('Station’s own service work keeps view and execute, never approve', () => {
    expect(may('service:scheduler', PROJECT, 'view')).toBe(true);
    expect(may('service:scheduler', PROJECT, 'execute')).toBe(true);
    expect(may('service:scheduler', PROJECT, 'approve')).toBe(false);
  });

  test('without the operator lookup, a retired device principal is only a person', () => {
    const strict = createProjectPrincipalPermission(membership);
    expect(strict(LEGACY_DEVICE, PROJECT, 'view')).toBe(false);
    expect(strict(LOCAL_OPERATOR_PRINCIPAL_ID, PROJECT, 'approve')).toBe(true);
  });
});
