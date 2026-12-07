import { describe, expect, it } from 'vitest';
import {
  AUTOPILOT_DEFAULT_DURATION_SECONDS,
  AUTOPILOT_MAX_DURATION_SECONDS,
  AUTOPILOT_MIN_DURATION_SECONDS,
  type AutopilotGrant,
  autopilotPostureForGrant,
  isAutopilotGrantActive,
  isValidAutopilotDurationSeconds,
  selectActiveAutopilotGrant,
} from '../autopilot.js';

function makeGrant(overrides: Partial<AutopilotGrant> = {}): AutopilotGrant {
  const createdAt = overrides.createdAt ?? 1_700_000_000_000;
  const expiry = overrides.expiry ?? {
    kind: 'duration' as const,
    seconds: 3600,
  };
  return {
    id: 'grant-1',
    scope: { kind: 'user' },
    expiry,
    createdAt,
    expiresAt:
      expiry.kind === 'duration' ? createdAt + expiry.seconds * 1000 : null,
    createdBy: 'operator',
    ...overrides,
  };
}

describe('autopilot contract helpers', () => {
  it('validates duration bounds strictly', () => {
    expect(
      isValidAutopilotDurationSeconds(AUTOPILOT_MIN_DURATION_SECONDS),
    ).toBe(true);
    expect(
      isValidAutopilotDurationSeconds(AUTOPILOT_DEFAULT_DURATION_SECONDS),
    ).toBe(true);
    expect(
      isValidAutopilotDurationSeconds(AUTOPILOT_MAX_DURATION_SECONDS),
    ).toBe(true);
    expect(isValidAutopilotDurationSeconds(59)).toBe(false);
    expect(isValidAutopilotDurationSeconds(86_401)).toBe(false);
    expect(isValidAutopilotDurationSeconds(120.5)).toBe(false);
    expect(isValidAutopilotDurationSeconds('3600')).toBe(false);
  });

  it('checks duration expiry and optional policy maxDurationSeconds ceiling', () => {
    const grant = makeGrant({
      createdAt: 100_000,
      expiry: { kind: 'duration', seconds: 3600 },
      expiresAt: 100_000 + 3_600_000,
    });
    expect(isAutopilotGrantActive(grant, { now: 100_000 + 3_599_999 })).toBe(
      true,
    );
    expect(isAutopilotGrantActive(grant, { now: 100_000 + 3_600_000 })).toBe(
      false,
    );
    // Policy ceiling tighter than grant duration narrows it immediately.
    expect(
      isAutopilotGrantActive(grant, {
        now: 100_000 + 600_000,
        maxDurationSeconds: 600,
      }),
    ).toBe(false);
  });

  it('binds until-restart grants strictly to the current bootId', () => {
    const grant = makeGrant({
      expiry: { kind: 'until-restart' },
      expiresAt: null,
      bootId: 'boot-a',
    });
    expect(
      isAutopilotGrantActive(grant, { now: 200_000, currentBootId: 'boot-a' }),
    ).toBe(true);
    expect(
      isAutopilotGrantActive(grant, { now: 200_000, currentBootId: 'boot-b' }),
    ).toBe(false);
    expect(isAutopilotGrantActive(grant, { now: 200_000 })).toBe(false);
  });

  it('prefers conversation-tree over user scope and matches descendant lineages', () => {
    const userGrant = makeGrant({
      id: 'user-grant',
      scope: { kind: 'user' },
      createdAt: 200_000,
    });
    const treeGrant = makeGrant({
      id: 'tree-grant',
      scope: { kind: 'conversation-tree', rootConversationId: 'conv-root' },
      createdAt: 100_000,
    });

    // Direct root match picks tree grant over user grant
    expect(
      selectActiveAutopilotGrant([userGrant, treeGrant], {
        conversationId: 'conv-root',
        now: 250_000,
      })?.id,
    ).toBe('tree-grant');

    // Child/grandchild match via ancestorConversationIds picks tree grant
    expect(
      selectActiveAutopilotGrant([userGrant, treeGrant], {
        conversationId: 'conv-grandchild',
        ancestorConversationIds: ['conv-child', 'conv-root'],
        now: 250_000,
      })?.id,
    ).toBe('tree-grant');

    // Unrelated conversation falls back to user grant
    expect(
      selectActiveAutopilotGrant([userGrant, treeGrant], {
        conversationId: 'conv-other',
        ancestorConversationIds: [],
        now: 250_000,
      })?.id,
    ).toBe('user-grant');

    // Without user grant, unrelated conversation gets undefined
    expect(
      selectActiveAutopilotGrant([treeGrant], {
        conversationId: 'conv-other',
        now: 250_000,
      }),
    ).toBeUndefined();
  });

  it('projects active and inactive postures cleanly', () => {
    expect(autopilotPostureForGrant(undefined)).toEqual({ active: false });
    const grant = makeGrant({ id: 'g-1' });
    expect(autopilotPostureForGrant(grant)).toEqual({
      active: true,
      grantId: 'g-1',
      scope: grant.scope,
      createdAt: grant.createdAt,
      expiresAt: grant.expiresAt,
    });
  });
});
