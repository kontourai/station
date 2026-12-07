import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import {
  PROVIDER_ACP,
  PROVIDER_CLAUDE,
  PROVIDER_CODEX,
} from '@kontourai/station-contracts/provider';
import { afterEach, describe, expect, it } from 'vitest';
import { installManagedApprovalCeiling } from '../../../security/managed-approval-ceiling.js';
import { ApprovalPosture } from '../approval-posture.js';

function setCeiling(maxApprovalMode: 'ask' | 'auto' | null): void {
  if (!maxApprovalMode) {
    installManagedApprovalCeiling(null);
    return;
  }
  const parsed = parseManagedPolicyDocument({
    schemaVersion: 1,
    organization: 'Acme',
    limits: { maxApprovalMode },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  installManagedApprovalCeiling({
    summary: summarizeManagedPolicy(parsed.document),
  });
}

describe('ApprovalPosture with Autopilot grants', () => {
  afterEach(() => {
    setCeiling(null);
  });

  it('resolves host confinement and never approval across Claude, Codex, OpenCode/ACP while Autopilot is active, then snaps back on revocation', async () => {
    let active = true;
    const posture = new ApprovalPosture({
      autopilotActive: (threadId) => active && threadId === 'child-thread',
      resolveStationDefault: async () => 'ask',
    });

    // Confinement promotes to host while Autopilot is active
    expect(posture.startConfinement('child-thread', null)).toBe('host');
    expect(posture.standingConfinement('child-thread', 'workspace')).toBe(
      'host',
    );
    expect(posture.startConfinement('other-thread', null)).toBe('workspace');

    // Start resolves to never on Claude, Codex, and Station-governed ACP/OpenCode
    for (const [provider, acpControl] of [
      [PROVIDER_CLAUDE, undefined],
      [PROVIDER_CODEX, undefined],
      [PROVIDER_ACP, 'station'],
      [PROVIDER_ACP, 'requests'],
    ] as const) {
      const started = await posture.resolve({
        threadId: 'child-thread',
        provider,
        phase: 'start',
        confinement: 'host',
        ...(acpControl ? { acpControl } : {}),
      });
      expect(started?.approvalMode).toBe('never');
    }

    // Revoking Autopilot immediately drops confinement and snaps the next turn back to default (`ask`)
    active = false;
    expect(posture.standingConfinement('child-thread', 'workspace')).toBe(
      'workspace',
    );
    const afterRevoke = await posture.resolve({
      threadId: 'child-thread',
      provider: PROVIDER_CLAUDE,
      phase: 'turn',
      confinement: 'workspace',
    });
    expect(afterRevoke?.approvalMode).toBe('ask');
  });

  it('never bypasses a managed approval ceiling below never', async () => {
    setCeiling('auto');
    const posture = new ApprovalPosture({
      autopilotActive: () => true,
      resolveStationDefault: async () => 'auto',
    });

    expect(posture.startConfinement('thread-1', null)).toBe('workspace');
    const resolved = await posture.resolve({
      threadId: 'thread-1',
      provider: PROVIDER_CLAUDE,
      phase: 'start',
      confinement: 'workspace',
    });
    expect(resolved?.approvalMode).toBe('auto');
  });
});
