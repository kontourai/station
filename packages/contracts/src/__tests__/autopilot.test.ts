import { describe, expect, it } from 'vitest';
import {
  type AutopilotGrant,
  autopilotPostureForGrant,
  effectiveAutopilotExpiresAt,
  isAutopilotGrantActive,
  selectActiveAutopilotGrant,
  selectMatchingAutopilotGrants,
} from '../autopilot.js';

const NOW = 1_700_000_000_000;
const OWNER = 'local-operator';

function makeGrant(overrides: Partial<AutopilotGrant> = {}): AutopilotGrant {
  return {
    id: 'grant-1',
    scope: { kind: 'user' },
    expiry: { kind: 'duration', seconds: 3600 },
    createdAt: NOW,
    expiresAt: NOW + 3_600_000,
    createdBy: 'operator',
    ownerPrincipalId: OWNER,
    ...overrides,
  };
}

describe('autopilot contracts', () => {
  it('evaluates duration grant activity and rejects at/after expiry', () => {
    const grant = makeGrant();
    expect(effectiveAutopilotExpiresAt(grant)).toBe(NOW + 3_600_000);
    expect(isAutopilotGrantActive(grant, { now: NOW })).toBe(true);
    expect(isAutopilotGrantActive(grant, { now: NOW + 3_599_999 })).toBe(true);
    expect(isAutopilotGrantActive(grant, { now: NOW + 3_600_000 })).toBe(false);
  });

  it('requires matching bootId for until-restart grants', () => {
    const grant = makeGrant({
      expiry: { kind: 'until-restart' },
      expiresAt: null,
      bootId: 'boot-a',
    });
    expect(
      isAutopilotGrantActive(grant, { now: NOW, currentBootId: 'boot-a' }),
    ).toBe(true);
    expect(
      isAutopilotGrantActive(grant, { now: NOW, currentBootId: 'boot-b' }),
    ).toBe(false);
    expect(isAutopilotGrantActive(grant, { now: NOW })).toBe(false);
  });

  it('prefers conversation-tree over user scope and matches descendants while returning all matches', () => {
    const userGrant = makeGrant({
      id: 'user-grant',
      scope: { kind: 'user' },
      createdAt: NOW + 1000,
      expiresAt: NOW + 3_601_000,
    });
    const treeGrant = makeGrant({
      id: 'tree-grant',
      scope: { kind: 'conversation-tree', rootConversationId: 'conv-root' },
      createdAt: NOW,
      expiresAt: NOW + 3_600_000,
    });
    expect(
      selectActiveAutopilotGrant([userGrant, treeGrant], {
        now: NOW + 2000,
        ownerPrincipalId: OWNER,
        conversationId: 'conv-child',
        ancestorConversationIds: ['conv-parent', 'conv-root'],
      })?.id,
    ).toBe('tree-grant');
    expect(
      selectMatchingAutopilotGrants([userGrant, treeGrant], {
        now: NOW + 2000,
        ownerPrincipalId: OWNER,
        conversationId: 'conv-child',
        ancestorConversationIds: ['conv-parent', 'conv-root'],
      }).map((g) => g.id),
    ).toEqual(['tree-grant', 'user-grant']);
    expect(
      selectActiveAutopilotGrant([treeGrant], {
        now: NOW + 2000,
        ownerPrincipalId: OWNER,
        conversationId: 'conv-other',
        ancestorConversationIds: [],
      }),
    ).toBeUndefined();
  });

  it('fails closed when ownerPrincipalId is missing or belongs to another person', () => {
    const userGrant = makeGrant({ id: 'user-grant' });
    expect(
      selectActiveAutopilotGrant([userGrant], {
        now: NOW,
        conversationId: 'conv-1',
      }),
    ).toBeUndefined();
    expect(
      selectActiveAutopilotGrant([userGrant], {
        now: NOW,
        ownerPrincipalId: 'mallory',
        conversationId: 'conv-1',
      }),
    ).toBeUndefined();
  });

  it('formats posture for active and inactive states', () => {
    expect(autopilotPostureForGrant(undefined)).toEqual({ active: false });
    const grant = makeGrant({
      id: 'g-active',
      scope: { kind: 'conversation-tree', rootConversationId: 'conv-1' },
    });
    expect(autopilotPostureForGrant(grant)).toEqual({
      active: true,
      grantId: 'g-active',
      scope: { kind: 'conversation-tree', rootConversationId: 'conv-1' },
      createdAt: NOW,
      expiresAt: NOW + 3_600_000,
    });
  });
});
