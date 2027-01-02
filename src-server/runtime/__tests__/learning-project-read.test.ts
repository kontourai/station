import { describe, expect, test } from 'vitest';
import { learningMayReadProject } from '../learning-project-read.js';

const admission = (
  localProjectId: string,
  actions: string[],
  status = 'active',
) => ({
  scope: { localProjectId },
  member: { status, actions },
});

/** Memberships as the membership service reports them, by principal. */
const membership = (rows: Record<string, ReturnType<typeof admission>[]>) =>
  ({
    admissionsForResolvedPrincipal: (principalId: string) =>
      rows[principalId] ?? [],
  }) as never;

describe('v2 (RD-7): which Projects a learning review reads for an actor', () => {
  const deps = {
    isOperatorOwnedPrincipalId: (id: string) => id === 'human:device:own-phone',
    membership: membership({
      'human:tailscale-serve:bob@example.test': [
        admission('shared', ['view']),
        admission('revoked', ['view'], 'revoked'),
      ],
      'human:deployment:issuer:carol': [admission('shared', ['view'])],
      'station:peer': [admission('shared', ['view'])],
    }),
  };

  test('a Tailscale person is held to their Project role like an account', () => {
    // Before the fix only an account member could ever read a Project here.
    expect(
      learningMayReadProject(
        'shared',
        'human:tailscale-serve:bob@example.test',
        deps,
      ),
    ).toBe(true);
    expect(
      learningMayReadProject(
        'private',
        'human:tailscale-serve:bob@example.test',
        deps,
      ),
    ).toBe(false);
    expect(
      learningMayReadProject(
        'revoked',
        'human:tailscale-serve:bob@example.test',
        deps,
      ),
    ).toBe(false);
    expect(
      learningMayReadProject('shared', 'human:deployment:issuer:carol', deps),
    ).toBe(true);
  });

  test('the operator reads every Project; another Station reads none', () => {
    expect(
      learningMayReadProject('private', 'human:local:operator', deps),
    ).toBe(true);
    expect(
      learningMayReadProject('private', 'human:device:own-phone', deps),
    ).toBe(true);
    expect(learningMayReadProject('shared', 'station:peer', deps)).toBe(false);
    expect(
      learningMayReadProject(
        'shared',
        'human:tailscale-serve:bob@example.test',
        {
          ...deps,
          membership: undefined,
        },
      ),
    ).toBe(false);
  });
});
