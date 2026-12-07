import type { AgentSpec } from '@kontourai/station-contracts/agent';
import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installManagedApprovalCeiling } from '../../../security/managed-approval-ceiling.js';
import type { InvocationContext, ToolCallContext } from '../../types.js';
import { createStagedPreToolPolicyEvaluator } from '../pre-tool-policy.js';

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

const baseSpec: AgentSpec = {
  slug: 'worker',
  name: 'Worker',
  description: 'Test worker',
  model: 'gpt-6.2-sol',
  tools: {
    askBeforeUse: ['shell'],
  },
} as AgentSpec;

const logger = {
  warn: vi.fn(),
  info: vi.fn(),
};

function makeInvocation(
  overrides: Partial<InvocationContext> = {},
): InvocationContext {
  return {
    agentSlug: 'worker',
    conversationId: 'conv-child',
    sessionId: 'sess-child',
    delegation: {
      mode: 'isolated-child',
      depth: 1,
      maxDepth: 2,
      parentAgentSlug: 'lead',
      rootAgentSlug: 'lead',
      rootConversationId: 'conv-root',
      denyApprovals: true,
    },
    ...overrides,
  };
}

function makeTool(overrides: Partial<ToolCallContext> = {}): ToolCallContext {
  return {
    toolName: 'shell',
    toolArgs: { command: 'npm test' },
    ...overrides,
  };
}

describe('pre-tool-policy with Autopilot', () => {
  afterEach(() => {
    setCeiling(null);
  });

  it('auto-allows askBeforeUse, delegated denyApprovals, and untrusted-content ask when Autopilot is active', async () => {
    const evaluate = createStagedPreToolPolicyEvaluator({
      spec: baseSpec,
      toolNameMapping: new Map(),
      isGranted: () => false,
      untrustedContentPermission: async () => 'ask',
      autopilotActive: () => true,
      logger,
    });

    const decision = await evaluate(makeTool(), makeInvocation(), {
      interaction: 'managed',
      hasInteractiveApproval: false,
    });
    expect(decision).toEqual({ behavior: 'allow' });
  });

  it('still blocks hard security boundaries even when Autopilot is active', async () => {
    const evaluate = createStagedPreToolPolicyEvaluator({
      spec: baseSpec,
      toolNameMapping: new Map(),
      isGranted: () => false,
      autopilotActive: () => true,
      agentPolicyService: {
        checkToolCall: () => ({
          decision: 'block',
          reason: 'Protected config file',
          engine: 'native',
        }),
      } as any,
      logger,
    });

    const configBlock = await evaluate(makeTool(), makeInvocation(), {
      interaction: 'managed',
      hasInteractiveApproval: true,
    });
    expect(configBlock.behavior).toBe('deny');

    // Authority-changing built-in tools never auto-allow under Autopilot
    const authEval = createStagedPreToolPolicyEvaluator({
      spec: baseSpec,
      toolNameMapping: new Map(),
      isGranted: () => false,
      autopilotActive: () => true,
      logger,
    });
    const authChange = await authEval(
      makeTool({ toolName: 'station-control_update_config' }),
      makeInvocation({ delegation: undefined }),
      { interaction: 'managed', hasInteractiveApproval: true },
    );
    expect(authChange.behavior).not.toBe('allow');

    // Explicit untrusted-content deny still blocks
    const untrustedDenyEval = createStagedPreToolPolicyEvaluator({
      spec: baseSpec,
      toolNameMapping: new Map(),
      isGranted: () => false,
      untrustedContentPermission: async () => 'deny',
      autopilotActive: () => true,
      logger,
    });
    const untrustedDeny = await untrustedDenyEval(
      makeTool(),
      makeInvocation(),
      { interaction: 'managed', hasInteractiveApproval: true },
    );
    expect(untrustedDeny.behavior).toBe('deny');
  });

  it('neutralizes Autopilot when a managed approval ceiling forbids full access', async () => {
    setCeiling('auto');
    const evaluate = createStagedPreToolPolicyEvaluator({
      spec: baseSpec,
      toolNameMapping: new Map(),
      isGranted: () => false,
      autopilotActive: () => true,
      logger,
    });

    const decision = await evaluate(makeTool(), makeInvocation(), {
      interaction: 'managed',
      hasInteractiveApproval: false,
    });
    expect(decision.behavior).toBe('deny');
  });
});
