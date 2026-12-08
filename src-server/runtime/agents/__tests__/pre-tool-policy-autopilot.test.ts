import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installManagedApprovalCeiling } from '../../../security/managed-approval-ceiling.js';
import { createLogger } from '../../../utils/logger.js';
import { createStagedPreToolPolicyEvaluator } from '../pre-tool-policy.js';

const logger = createLogger({
  name: 'pre-tool-policy-autopilot-test',
  level: 'error',
});

function setManagedMaxApprovalMode(mode: 'ask' | 'auto' | 'never' | null) {
  if (!mode) {
    installManagedApprovalCeiling(null);
    return;
  }
  const parsed = parseManagedPolicyDocument({
    schemaVersion: 1,
    organization: 'Acme',
    limits: { maxApprovalMode: mode },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  installManagedApprovalCeiling({
    summary: summarizeManagedPolicy(parsed.document),
  });
}

function makeEvaluator(overrides: {
  autopilotActive?: boolean;
  configProtectionBlock?: boolean;
  untrusted?: 'allow' | 'ask' | 'deny';
  guardianDecision?: 'allow' | 'deny' | 'defer';
}) {
  return createStagedPreToolPolicyEvaluator({
    spec: {
      name: 'tester',
      prompt: 'test',
      tools: { askBeforeUse: ['bash'] },
    } as never,
    logger,
    toolNameMapping: new Map(),
    isGranted: () => false,
    autopilotActive: () => overrides.autopilotActive === true,
    agentPolicyService: overrides.configProtectionBlock
      ? ({
          checkToolCall: () => ({
            decision: 'block',
            reason: 'Protected config file',
            reasonAuthor: 'station',
            engine: 'native',
          }),
        } as never)
      : undefined,
    untrustedContentPermission: overrides.untrusted
      ? async () => overrides.untrusted
      : undefined,
    approvalGuardian: overrides.guardianDecision
      ? ({
          isEnabled: () => true,
          getMode: () => 'enforce',
          readConversation: () => ({
            conversationKey: 'conv-1',
            currentTurnInteractive: true,
            userMessages: [],
          }),
          reviewToolCall: vi.fn().mockResolvedValue({
            decision: overrides.guardianDecision,
            reason: 'Blocked by guardian policy',
          }),
        } as never)
      : undefined,
  });
}

afterEach(() => {
  setManagedMaxApprovalMode(null);
});

describe('pre-tool-policy with bounded Autopilot', () => {
  it('auto-allows interactive asks and delegated child calls, but excludes unattended non-delegated runs', async () => {
    const evaluate = makeEvaluator({
      autopilotActive: true,
      untrusted: 'ask',
    });

    const interactive = await evaluate(
      { toolCallId: 'tc-1', toolName: 'bash', toolArgs: { command: 'ls' } },
      { agentSlug: 'tester', conversationId: 'conv-1' },
      { interaction: 'managed', hasInteractiveApproval: true },
    );
    expect(interactive).toEqual({ behavior: 'allow' });

    const delegatedChild = await evaluate(
      { toolCallId: 'tc-2', toolName: 'bash', toolArgs: { command: 'ls' } },
      {
        agentSlug: 'tester',
        conversationId: 'conv-child',
        delegation: {
          mode: 'isolated-child',
          depth: 1,
          maxDepth: 3,
          parentAgentSlug: agentId('parent'),
          rootAgentSlug: agentId('parent'),
          denyApprovals: true,
          rootConversationId: 'conv-1',
        },
      },
      { interaction: 'managed', hasInteractiveApproval: false },
    );
    expect(delegatedChild).toEqual({ behavior: 'allow' });

    const unattended = await evaluate(
      { toolCallId: 'tc-3', toolName: 'bash', toolArgs: { command: 'ls' } },
      { agentSlug: 'tester', conversationId: 'conv-cron' },
      { interaction: 'managed', hasInteractiveApproval: false },
    );
    expect(unattended.behavior).toBe('deny');
  });

  it('never bypasses enforce-mode guardian denies, hard denies, authority-changing tools, or managed ceiling', async () => {
    const guardianDeny = makeEvaluator({
      autopilotActive: true,
      guardianDecision: 'deny',
    });
    expect(
      (
        await guardianDeny(
          {
            toolCallId: 'tc-4',
            toolName: 'bash',
            toolArgs: { command: 'rm -rf /tmp/x' },
          },
          { agentSlug: 'tester', conversationId: 'conv-1' },
          { interaction: 'managed', hasInteractiveApproval: true },
        )
      ).behavior,
    ).toBe('deny');

    const configProtected = makeEvaluator({
      autopilotActive: true,
      configProtectionBlock: true,
    });
    expect(
      (
        await configProtected(
          {
            toolCallId: 'tc-5',
            toolName: 'write_file',
            toolArgs: { path: '~/.station/config.json' },
          },
          { agentSlug: 'tester', conversationId: 'conv-1' },
          { interaction: 'managed', hasInteractiveApproval: true },
        )
      ).behavior,
    ).toBe('deny');

    const delegatedBlocked = makeEvaluator({
      autopilotActive: true,
    });
    expect(
      (
        await delegatedBlocked(
          { toolCallId: 'tc-6', toolName: 'delegate_task', toolArgs: {} },
          {
            agentSlug: 'tester',
            conversationId: 'conv-child',
            delegation: {
              mode: 'isolated-child',
              depth: 1,
              maxDepth: 3,
              parentAgentSlug: agentId('parent'),
              rootAgentSlug: agentId('parent'),
              denyApprovals: true,
              allowedTools: ['read_file'],
            },
          },
          { interaction: 'managed', hasInteractiveApproval: true },
        )
      ).behavior,
    ).toBe('deny');

    const untrustedDenied = makeEvaluator({
      autopilotActive: true,
      untrusted: 'deny',
    });
    expect(
      (
        await untrustedDenied(
          {
            toolCallId: 'tc-7',
            toolName: 'bash',
            toolArgs: { command: 'curl example.com' },
          },
          { agentSlug: 'tester', conversationId: 'conv-1' },
          { interaction: 'managed', hasInteractiveApproval: true },
        )
      ).behavior,
    ).toBe('deny');

    const authorityChange = makeEvaluator({ autopilotActive: true });
    const authRes = await authorityChange(
      {
        toolCallId: 'tc-8',
        toolName: 'station-control_update_config',
        toolArgs: { defaultApprovalMode: 'never' },
      },
      { agentSlug: 'tester', conversationId: 'conv-1' },
      { interaction: 'managed', hasInteractiveApproval: true },
    );
    expect(authRes.behavior).toBe('ask');
  });

  it('disables Autopilot auto-allow immediately when managed ceiling forbids never or when revoked during guardian review', async () => {
    setManagedMaxApprovalMode('auto');
    const evaluate = makeEvaluator({ autopilotActive: true });
    const res = await evaluate(
      { toolCallId: 'tc-9', toolName: 'bash', toolArgs: { command: 'ls' } },
      { agentSlug: 'tester', conversationId: 'conv-1' },
      { interaction: 'managed', hasInteractiveApproval: true },
    );
    expect(res.behavior).toBe('ask');

    setManagedMaxApprovalMode(null);
    let active = true;
    const midRevoke = createStagedPreToolPolicyEvaluator({
      spec: {
        name: 'tester',
        prompt: 'test',
        tools: { askBeforeUse: ['bash'] },
      } as never,
      logger,
      toolNameMapping: new Map(),
      isGranted: () => false,
      autopilotActive: () => active,
      approvalGuardian: {
        isEnabled: () => true,
        getMode: () => 'review',
        readConversation: () => ({
          conversationKey: 'conv-1',
          currentTurnInteractive: true,
          userMessages: [],
        }),
        reviewToolCall: vi.fn().mockImplementation(async () => {
          active = false;
          return { decision: 'defer', reason: 'needs review' };
        }),
      } as never,
    });
    const afterMidRevoke = await midRevoke(
      { toolCallId: 'tc-10', toolName: 'bash', toolArgs: { command: 'ls' } },
      { agentSlug: 'tester', conversationId: 'conv-1' },
      { interaction: 'managed', hasInteractiveApproval: true },
    );
    expect(afterMidRevoke.behavior).toBe('ask');
  });
});
