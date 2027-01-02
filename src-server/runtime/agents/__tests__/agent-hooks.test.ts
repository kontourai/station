import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWithAgentTurn } from '@kontourai/agent-runtime';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  ensureIntegrationInstanceId,
  saveIntegrationConfig,
} from '../../../domain/config-loader-storage.js';
import { AgentPolicyService } from '../../../services/agents/agent-policy-service.js';
import { makeUnattendedGrantResolver } from '../../../services/agents/unattended-grant-resolver.js';
import {
  principalKey,
  UnattendedGrantStore,
  unattendedGrantStorePath,
} from '../../../services/agents/unattended-grant-store.js';
import { ApprovalGuardianService } from '../../../services/approvals/approval-guardian.js';
import { NO_PERSON_INTENT } from '../../../services/approvals/guardian-conversation.js';
import { MCPToolProvenanceGeneration } from '../../../services/orchestration/mcp-tool-provenance.js';
import {
  type MCPToolNameMappingEntry,
  normalizeLoadedMCPTools,
} from '../../tools/mcp-tool-names.js';
import { createAgentHooks } from '../agent-hooks.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  policyChecks: { add: vi.fn() },
  toolDenials: { add: vi.fn() },
  pluginGrantsStoreCorruption: { add: vi.fn() },
  unattendedGrantStoreUnavailable: { add: vi.fn() },
  unattendedGrantUses: { add: vi.fn() },
  unattendedGrantOperations: { add: vi.fn() },
  approvalGuardianOps: { add: vi.fn() },
}));

vi.mock(
  '@kontourai/station-shared/lifecycle-events',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-shared/lifecycle-events')
      >();
    return {
      ...actual,
      // The stores take the ASYNC lock since archive#2646; overriding only the sync
      // twin left this injection inert and the grants store failing with
      // `store infrastructure failure (ENOENT)`.
      acquireFileMutationLockAsync: (
        lock: string,
        options?: Parameters<typeof actual.acquireFileMutationLockAsync>[1],
      ) =>
        actual.acquireFileMutationLockAsync(lock, {
          ...options,
          birthFingerprint: () => 'agent-hooks-unattended-grant-test',
        }),
    };
  },
);

const { toolDenials } = await import('../../../telemetry/metrics.js');
const makeToolHome = trackTempDirs();

beforeEach(() => {
  vi.mocked(toolDenials.add).mockClear();
});

function createDeps(overrides: Record<string, unknown> = {}) {
  return {
    spec: {
      name: 'Planner',
      prompt: 'Plan carefully',
      tools: { autoApprove: ['github_*'] },
    },
    appConfig: {},
    configLoader: {
      loadAgent: vi.fn(),
    },
    agentFixedTokens: new Map(),
    memoryAdapters: new Map(),
    approvalRegistry: {} as any,
    approvalGuardian: undefined,
    toolNameMapping: new Map(),
    logger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    ...overrides,
  } as any;
}

describe('createAgentHooks', () => {
  test('blocks tool execution after its runtime generation is revoked', async () => {
    let current = true;
    const deps = createDeps({
      isCurrentRuntimeGeneration: vi.fn(() => current),
    });
    const hooks = createAgentHooks(deps);
    current = false;

    const approved = await hooks.beforeToolCall!(
      {
        toolName: 'github_create_issue',
        toolCallId: 'tool-1',
        toolArgs: {},
      },
      { agentSlug: 'planner', conversationId: 'conv-1' },
    );

    expect(approved).toMatchObject({
      allowed: false,
      reason: expect.stringContaining(
        "this agent's configuration changed after this session started. Retrying in this turn will be refused again",
      ),
    });
    expect(deps.logger.warn).toHaveBeenCalledWith(
      'Stale agent generation blocked tool execution',
      {
        toolName: 'github_create_issue',
        agentSlug: 'planner',
        conversationId: 'conv-1',
        generation: 'replaced',
      },
    );
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'stale_generation',
    });
  });

  test('blocks tools that are disallowed for delegated child sessions', async () => {
    const hooks = createAgentHooks(createDeps());

    const approved = await hooks.beforeToolCall!(
      {
        toolName: 'station-control_send_message',
        toolCallId: 'tool-1',
        toolArgs: {},
      },
      {
        agentSlug: 'planner',
        conversationId: 'conv-1',
        delegation: {
          mode: 'isolated-child',
          depth: 1,
          maxDepth: 2,
          parentAgentSlug: agentId('root'),
          rootAgentSlug: agentId('root'),
          blockedTools: ['station-control_send_message'],
        },
      },
    );

    expect(approved).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('delegated child session'),
      // archive#3091: a denial produced by the staged pre-tool policy
      // evaluator (this is pre-tool-policy.ts's `delegated_tool_blocked`
      // deny()) must reach the caller with `policyDenied: true` intact —
      // this is what the UI's policy-denied badge derives from.
      policyDenied: true,
    });
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'delegated_tool_blocked',
    });
  });

  test('denies approval-bound tools inside delegated child sessions', async () => {
    const hooks = createAgentHooks(createDeps());
    hooks.requestApproval = vi.fn().mockResolvedValue(true);

    const approved = await hooks.beforeToolCall!(
      {
        toolName: 'filesystem_write',
        toolCallId: 'tool-1',
        toolArgs: {},
      },
      {
        agentSlug: 'planner',
        conversationId: 'conv-1',
        delegation: {
          mode: 'isolated-child',
          depth: 1,
          maxDepth: 2,
          parentAgentSlug: agentId('root'),
          rootAgentSlug: agentId('root'),
          denyApprovals: true,
        },
      },
    );

    expect(approved).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('delegated child sessions cannot grant'),
    });
    expect(hooks.requestApproval).not.toHaveBeenCalled();
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'delegation_deny_approvals',
    });
  });

  test('keeps guardian approval for attended invocations', async () => {
    const guardian = {
      isEnabled: vi.fn(() => true),
      getMode: vi.fn(() => 'review'),
      readConversation: () => NO_PERSON_INTENT,
      reviewToolCall: vi.fn().mockResolvedValue({
        decision: 'allow',
        reason: 'Safe and scoped.',
      }),
    };
    const hooks = createAgentHooks(createDeps({ approvalGuardian: guardian }));

    await expect(
      hooks.beforeToolCall!(
        {
          toolName: 'filesystem_write',
          toolCallId: 'tool-1',
          toolArgs: { path: 'notes.md' },
        },
        { agentSlug: 'planner', conversationId: 'conv-1' },
      ),
    ).resolves.toBe(true);
    expect(guardian.reviewToolCall).toHaveBeenCalledOnce();
  });

  test('denies tool execution when the guardian blocks in enforce mode', async () => {
    const hooks = createAgentHooks(
      createDeps({
        approvalGuardian: {
          isEnabled: () => true,
          getMode: () => 'enforce',
          readConversation: () => NO_PERSON_INTENT,
          reviewToolCall: vi.fn().mockResolvedValue({
            decision: 'deny',
            reason: 'Too destructive.',
          }),
        },
      }),
    );
    hooks.requestApproval = vi.fn().mockResolvedValue(true);

    const approved = await hooks.beforeToolCall!(
      {
        toolName: 'filesystem_write',
        toolCallId: 'tool-1',
        toolArgs: { path: '/etc/passwd' },
      },
      {
        agentSlug: 'planner',
        conversationId: 'conv-1',
      },
    );

    expect(approved).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('Too destructive.'),
    });
    expect(hooks.requestApproval).not.toHaveBeenCalled();
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'guardian_denied',
    });
  });

  // #4827: the ledger is shared by every Agent's hooks, so each test below
  // uses a conversation id of its own.
  test('after three guardian denials in a row the next refused call goes to the conversation approval requester', async () => {
    const reviewToolCall = vi.fn().mockResolvedValue({
      decision: 'deny',
      reason: 'Force push was not asked for.',
    });
    const hooks = createAgentHooks(
      createDeps({
        approvalGuardian: {
          isEnabled: () => true,
          getMode: () => 'enforce',
          readConversation: () => NO_PERSON_INTENT,
          reviewToolCall,
        },
      }),
    );
    const requester = vi.fn().mockResolvedValue(true);
    hooks.registerApprovalRequester('conv-escalate-4827', requester);
    const call = {
      toolName: 'run_terminal',
      toolCallId: 'tool-1',
      toolArgs: { command: 'git push --force' },
    };
    const invocation = {
      agentSlug: 'planner',
      conversationId: 'conv-escalate-4827',
    };

    for (let index = 0; index < 3; index += 1)
      await expect(
        hooks.beforeToolCall!(call, invocation),
      ).resolves.toMatchObject({
        allowed: false,
        reason: expect.stringContaining('Force push was not asked for.'),
      });
    expect(requester).not.toHaveBeenCalled();

    await expect(hooks.beforeToolCall!(call, invocation)).resolves.toBe(true);
    expect(requester).toHaveBeenCalledOnce();
    expect(requester).toHaveBeenCalledWith(
      call,
      'Force push was not asked for.',
    );
    expect(reviewToolCall).toHaveBeenCalledTimes(4);
  });

  test('with no approval requester the escalation stays a guardian denial', async () => {
    const hooks = createAgentHooks(
      createDeps({
        approvalGuardian: {
          isEnabled: () => true,
          getMode: () => 'enforce',
          readConversation: () => NO_PERSON_INTENT,
          reviewToolCall: vi.fn().mockResolvedValue({
            decision: 'deny',
            reason: 'Force push was not asked for.',
          }),
        },
      }),
    );
    const invocation = {
      agentSlug: 'planner',
      conversationId: 'conv-unattended-4827',
    };
    for (let index = 0; index < 5; index += 1)
      await expect(
        hooks.beforeToolCall!(
          {
            toolName: 'run_terminal',
            toolCallId: 'tool-1',
            toolArgs: { command: 'git push --force' },
          },
          invocation,
        ),
      ).resolves.toMatchObject({
        allowed: false,
        reason: expect.stringContaining('was denied by the approval guardian'),
      });
  });

  test('falls back to human approval when the guardian defers', async () => {
    const hooks = createAgentHooks(
      createDeps({
        approvalGuardian: {
          isEnabled: () => true,
          getMode: () => 'review',
          readConversation: () => NO_PERSON_INTENT,
          reviewToolCall: vi.fn().mockResolvedValue({
            decision: 'defer',
            reason: 'Unclear.',
          }),
        },
      }),
    );
    hooks.requestApproval = vi.fn().mockResolvedValue(true);

    const approved = await hooks.beforeToolCall!(
      {
        toolName: 'filesystem_write',
        toolCallId: 'tool-1',
        toolArgs: { path: 'notes.md' },
      },
      {
        agentSlug: 'planner',
        conversationId: 'conv-1',
      },
    );

    expect(approved).toBe(true);
    expect(hooks.requestApproval).toHaveBeenCalledOnce();
  });

  test("an answer of another provider does not ask for Bedrock's models or prices", async () => {
    const modelCatalog = {
      listModels: vi.fn(async () => []),
      getModelPricing: vi.fn(async () => []),
    };
    const addMessage = vi.fn().mockResolvedValue(undefined);
    const answer = async (type: string) => {
      const provider = {
        id: 'mine',
        type,
        name: 'Mine',
        enabled: true,
        capabilities: ['llm'],
        config: { defaultModel: 'model-a' },
      };
      const deps = createDeps({
        spec: {
          name: 'Planner',
          prompt: 'Plan carefully',
          execution: { modelConnectionId: 'mine', modelId: 'model-a' },
        },
        appConfig: { defaultModel: 'model-a', defaultLLMProvider: 'mine' },
        configLoader: {
          loadAgent: vi.fn().mockResolvedValue({ model: 'model-a' }),
        },
        listProviderConnections: () => [provider],
        modelCatalog,
        memoryAdapters: new Map([
          [
            'planner',
            {
              getConversation: vi
                .fn()
                .mockResolvedValue({ resourceId: 'planner', metadata: {} }),
              getMessages: vi
                .fn()
                .mockResolvedValue([{ role: 'assistant', content: 'hi' }]),
              updateConversation: vi.fn().mockResolvedValue(undefined),
              removeLastMessage: vi.fn().mockResolvedValue(undefined),
              addMessage,
              applyEnrichmentUsage: vi.fn().mockResolvedValue(undefined),
            },
          ],
        ]),
      });
      await createAgentHooks(deps).afterInvocation!({
        invocation: {
          agentSlug: 'planner',
          conversationId: 'conv-1',
          userId: 'user-1',
        },
        usage: { completionTokens: 7 },
        toolCallCount: 0,
      });
    };

    await answer('ollama');
    expect(addMessage).toHaveBeenCalledOnce();
    expect(modelCatalog.listModels).not.toHaveBeenCalled();
    expect(modelCatalog.getModelPricing).not.toHaveBeenCalled();

    await answer('bedrock');
    expect(modelCatalog.listModels).toHaveBeenCalledOnce();
  });

  test('message enrichment preserves absent token categories', async () => {
    const addMessage = vi.fn().mockResolvedValue(undefined);
    const adapter = {
      getConversation: vi.fn().mockResolvedValue({
        resourceId: 'planner',
        metadata: {},
      }),
      getMessages: vi.fn().mockResolvedValue([
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi' },
      ]),
      updateConversation: vi.fn().mockResolvedValue(undefined),
      removeLastMessage: vi.fn().mockResolvedValue(undefined),
      addMessage,
      applyEnrichmentUsage: vi.fn().mockResolvedValue(undefined),
    };
    const deps = createDeps({
      appConfig: { defaultModel: 'model-a' },
      configLoader: {
        loadAgent: vi.fn().mockResolvedValue({ model: 'model-a' }),
      },
      memoryAdapters: new Map([['planner', adapter]]),
    });
    const hooks = createAgentHooks(deps);

    await hooks.afterInvocation!({
      invocation: {
        agentSlug: 'planner',
        conversationId: 'conv-1',
        userId: 'user-1',
      },
      usage: { completionTokens: 7 },
      toolCallCount: 0,
    });

    const enrichedUsage = addMessage.mock.calls[0]?.[0]?.metadata?.usage;
    const persistedUsage = addMessage.mock.calls[0]?.[3]?.usage;
    expect(enrichedUsage).toEqual({
      outputTokens: 7,
      totalTokens: 7,
      estimatedCost: null,
    });
    expect(persistedUsage).toEqual(enrichedUsage);
    expect(enrichedUsage).not.toHaveProperty('inputTokens');
    const persistedStats =
      adapter.updateConversation.mock.calls[0]?.[1]?.metadata?.stats;
    expect(persistedStats).not.toHaveProperty('inputTokens');
    expect(persistedStats).toMatchObject({ outputTokens: 7, totalTokens: 7 });
  });
});

describe('createAgentHooks — turns a model reported no usage for (#5390)', () => {
  function statsAdapter() {
    let metadata: Record<string, unknown> = {};
    return {
      getConversation: vi.fn(async () => ({ resourceId: 'station', metadata })),
      getMessages: vi.fn().mockResolvedValue([
        { role: 'user', content: 'hello there' },
        { role: 'assistant', content: 'You said: hello there' },
      ]),
      updateConversation: vi.fn(
        async (_id: string, update: { metadata: Record<string, unknown> }) => {
          metadata = update.metadata;
        },
      ),
      removeLastMessage: vi.fn().mockResolvedValue(undefined),
      addMessage: vi.fn().mockResolvedValue(undefined),
      applyEnrichmentUsage: vi.fn().mockResolvedValue(undefined),
      stats: () => metadata.stats as Record<string, unknown> | undefined,
    };
  }
  const turn = { agentSlug: 'default', conversationId: 'c1', userId: 'u1' };

  test('counts each turn and its tool calls, and leaves token counts and cost absent', async () => {
    const adapter = statsAdapter();
    const hooks = createAgentHooks(
      createDeps({
        appConfig: { defaultModel: 'scripted-echo' },
        configLoader: { loadAgent: vi.fn().mockResolvedValue({}) },
        memoryAdapters: new Map([['default', adapter]]),
      }),
    );

    await hooks.afterInvocation!({ invocation: turn, toolCallCount: 2 });
    await hooks.afterInvocation!({ invocation: turn, toolCallCount: 1 });

    const stats = adapter.stats()!;
    expect(stats).toMatchObject({ turns: 2, toolCalls: 3 });
    for (const field of ['inputTokens', 'outputTokens', 'totalTokens'])
      expect(stats, field).not.toHaveProperty(field);
    expect(stats.estimatedCost).toBeNull();
    // Nothing was reported, so the last message is not re-written.
    expect(adapter.removeLastMessage).not.toHaveBeenCalled();
  });

  test('a durable turn replayed under one invocation id is folded into the stats once', async () => {
    // A durable runtime can run the turn-end hook again for the same
    // invocation (a resumed turn); the receipt must keep it from counting twice.
    const adapter = statsAdapter();
    const hooks = createAgentHooks(
      createDeps({
        appConfig: { defaultModel: 'scripted-echo' },
        configLoader: { loadAgent: vi.fn().mockResolvedValue({}) },
        memoryAdapters: new Map([['default', adapter]]),
      }),
    );
    const lease = { key: { invocationId: 'invocation-1' } } as any;
    const end = () =>
      runWithAgentTurn(lease, () =>
        hooks.afterInvocation!({
          invocation: turn,
          usage: { promptTokens: 4, completionTokens: 2 },
          toolCallCount: 1,
        }),
      );

    await end();
    await end();

    expect(adapter.stats()).toMatchObject({
      turns: 1,
      toolCalls: 1,
      inputTokens: 4,
      outputTokens: 2,
    });
  });

  test('a failed turn with nothing reported records nothing', async () => {
    const adapter = statsAdapter();
    const hooks = createAgentHooks(
      createDeps({
        configLoader: { loadAgent: vi.fn().mockResolvedValue({}) },
        memoryAdapters: new Map([['default', adapter]]),
      }),
    );

    await hooks.afterInvocation!({
      invocation: turn,
      toolCallCount: 0,
      error: new Error('model failed'),
    });

    expect(adapter.updateConversation).not.toHaveBeenCalled();
  });

  test("records the built-in agent's reported usage although it has no agent file", async () => {
    // The built-in Station agent: loading its agent file throws. That used to
    // drop every turn's stats, so a model that did report usage read as one
    // that reported none.
    const adapter = statsAdapter();
    const deps = createDeps({
      appConfig: { defaultModel: 'scripted-echo' },
      configLoader: {
        loadAgent: vi
          .fn()
          .mockRejectedValue(new Error("Agent 'default' not found")),
      },
      memoryAdapters: new Map([['default', adapter]]),
    });
    const hooks = createAgentHooks(deps);

    await hooks.afterInvocation!({
      invocation: turn,
      usage: { promptTokens: 1, completionTokens: 0, totalTokens: 1 },
      toolCallCount: 0,
    });

    expect(deps.logger.error).not.toHaveBeenCalled();
    // A reported 0 stays 0.
    expect(adapter.stats()).toMatchObject({
      inputTokens: 1,
      outputTokens: 0,
      totalTokens: 1,
      turns: 1,
    });
  });
});

describe('createAgentHooks — Flow Agents policy seams (S3)', () => {
  const workspaces: string[] = [];

  afterEach(() => {
    for (const dir of workspaces.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function optedInWorkspace(): string {
    const dir = mkdtempSync(join(tmpdir(), 'agent-hooks-policy-'));
    workspaces.push(dir);
    mkdirSync(join(dir, '.flow-agents'), { recursive: true });
    return dir;
  }

  function policyService(): AgentPolicyService {
    return new AgentPolicyService({
      env: { ...process.env, SA_HOOK_PROFILE: '', SA_DISABLED_HOOKS: '' },
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
  }

  test('config-protection blocks a protected-config write before dispatch', async () => {
    const ws = optedInWorkspace();
    const deps = createDeps({ agentPolicyService: policyService() });
    const hooks = createAgentHooks(deps);
    hooks.requestApproval = vi.fn().mockResolvedValue(true);

    const approved = await hooks.beforeToolCall!(
      {
        toolName: 'fs_write',
        toolCallId: 'tool-1',
        toolArgs: { path: join(ws, 'biome.json'), content: '{}' },
      },
      { agentSlug: 'planner', conversationId: 'conv-1' },
    );

    expect(approved).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('config-protection'),
    });
    expect(hooks.requestApproval).not.toHaveBeenCalled();
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'policy_config_protection',
    });
    expect(deps.logger.warn).toHaveBeenCalledWith(
      'Policy blocked tool execution (config-protection)',
      expect.objectContaining({
        toolName: 'fs_write',
        engine: 'native',
        reason: expect.stringContaining('biome.json'),
      }),
    );
  });

  test('safe writes in an opted-in workspace still flow to approval', async () => {
    const ws = optedInWorkspace();
    const hooks = createAgentHooks(
      createDeps({ agentPolicyService: policyService() }),
    );
    hooks.requestApproval = vi.fn().mockResolvedValue(true);

    const approved = await hooks.beforeToolCall!(
      {
        toolName: 'fs_write',
        toolCallId: 'tool-1',
        toolArgs: { path: join(ws, 'src', 'index.ts'), content: 'x' },
      },
      { agentSlug: 'planner', conversationId: 'conv-1' },
    );

    expect(approved).toBe(true);
    expect(hooks.requestApproval).toHaveBeenCalledOnce();
  });

  test('keeps concurrent conversation approval requesters task-scoped', async () => {
    const hooks = createAgentHooks(createDeps());
    const firstRequester = vi.fn().mockResolvedValue(true);
    const secondRequester = vi.fn().mockResolvedValue(false);
    const releaseFirst = hooks.registerApprovalRequester(
      'conversation-1',
      firstRequester,
    );
    hooks.registerApprovalRequester('conversation-2', secondRequester);
    const tool = {
      toolName: 'fs_write',
      toolCallId: 'tool-1',
      toolArgs: { path: 'README.md', content: 'x' },
    };

    await expect(
      hooks.beforeToolCall!(tool, {
        agentSlug: 'planner',
        conversationId: 'conversation-1',
      }),
    ).resolves.toBe(true);
    const secondDenial = await hooks.beforeToolCall!(tool, {
      agentSlug: 'planner',
      conversationId: 'conversation-2',
    });
    expect(secondDenial).toMatchObject({
      allowed: false,
      reason: expect.any(String),
    });
    // archive#3091: a human declining via the approval requester is NOT a
    // policy denial — `policyDenied` must stay unset here, or the UI would
    // mislabel a user's own choice as something Station's policy blocked.
    expect((secondDenial as { policyDenied?: true }).policyDenied).toBe(
      undefined,
    );
    // archive#3210 (the inversion): this reason is a PURE Station template —
    // it embeds no guardian, hook, or tool-supplied prose — yet the absent
    // `policyDenied` marker was making both engine adapters redact it to
    // `Tool call failed.`, so the user who clicked Deny was told nothing
    // about their own decision. Authorship is now marked separately, and it
    // is what carries the words.
    expect(
      (secondDenial as { stationComposedReason?: true }).stationComposedReason,
    ).toBe(true);
    expect((secondDenial as { reason: string }).reason).toBe(
      "Tool 'fs_write' was denied: the user declined the approval request.",
    );

    expect(firstRequester).toHaveBeenCalledOnce();
    expect(secondRequester).toHaveBeenCalledOnce();
    releaseFirst();
    // archive#1834: once the requester is released the conversation has no
    // approval channel any more — the gate fails closed instead of silently
    // approving (the pre-fix behavior this assertion used to pin).
    await expect(
      hooks.beforeToolCall!(tool, {
        agentSlug: 'planner',
        conversationId: 'conversation-1',
      }),
    ).resolves.toMatchObject({ allowed: false });
    expect(firstRequester).toHaveBeenCalledOnce();
  });

  test('non-opted workspaces see zero behavior change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-hooks-plain-'));
    workspaces.push(dir);
    const hooks = createAgentHooks(
      createDeps({ agentPolicyService: policyService() }),
    );
    hooks.requestApproval = vi.fn().mockResolvedValue(true);

    const approved = await hooks.beforeToolCall!(
      {
        toolName: 'fs_write',
        toolCallId: 'tool-1',
        toolArgs: { path: join(dir, 'biome.json'), content: '{}' },
      },
      { agentSlug: 'planner', conversationId: 'conv-1' },
    );

    expect(approved).toBe(true);
  });

  test('quality gate runs after successful writes and logs its warnings', () => {
    const ws = optedInWorkspace();
    const service = policyService();
    const afterWriteSpy = vi
      .spyOn(service, 'afterWrite')
      .mockReturnValue({ warnings: ['format drift in notes.md'] });
    const deps = createDeps({ agentPolicyService: service });
    const hooks = createAgentHooks(deps);

    hooks.afterToolCall!(
      {
        toolName: 'fs_write',
        toolCallId: 'tool-1',
        toolArgs: { path: join(ws, 'notes.md') },
      },
      { output: 'ok' },
      { agentSlug: 'planner', conversationId: 'conv-1' },
    );

    expect(afterWriteSpy).toHaveBeenCalledWith(join(ws, 'notes.md'), {
      runtimeKind: 'managed',
    });
    expect(deps.logger.warn).toHaveBeenCalledWith(
      'Policy quality-gate warning',
      expect.objectContaining({ warning: 'format drift in notes.md' }),
    );
  });

  test('quality gate skips failed tool calls and non-write tools', () => {
    const ws = optedInWorkspace();
    const service = policyService();
    const afterWriteSpy = vi.spyOn(service, 'afterWrite');
    const hooks = createAgentHooks(createDeps({ agentPolicyService: service }));

    hooks.afterToolCall!(
      {
        toolName: 'fs_write',
        toolCallId: 'tool-1',
        toolArgs: { path: join(ws, 'notes.md') },
      },
      { error: new Error('boom') },
      { agentSlug: 'planner' },
    );
    hooks.afterToolCall!(
      {
        toolName: 'read_file',
        toolCallId: 'tool-2',
        toolArgs: { path: join(ws, 'notes.md') },
      },
      { output: 'ok' },
      { agentSlug: 'planner' },
    );

    expect(afterWriteSpy).not.toHaveBeenCalled();
  });
});

describe('createAgentHooks — fail-closed approval fallthrough (station#1834)', () => {
  test('unattended principal is behavior-neutral across the approval gate', async () => {
    const principal = {
      kind: 'voice' as const,
      agentSlug: 'planner',
      sessionId: 'voice-session-1',
    };
    const invocation = { agentSlug: 'planner' };
    const cases = [
      {
        name: 'auto-approved read-only tool',
        tool: {
          toolName: 'github_get_issue',
          toolCallId: 'auto-approved',
          toolArgs: {},
        },
        deps: () => createDeps(),
      },
      {
        name: 'guardian allow',
        tool: {
          toolName: 'filesystem_write',
          toolCallId: 'guardian-allow',
          toolArgs: { path: 'notes.md' },
        },
        deps: () =>
          createDeps({
            approvalGuardian: {
              isEnabled: () => true,
              getMode: () => 'enforce',
              readConversation: () => NO_PERSON_INTENT,
              reviewToolCall: vi.fn().mockResolvedValue({
                decision: 'allow',
                reason: 'Safe and scoped.',
              }),
            },
          }),
      },
      {
        name: 'guardian enforce deny',
        tool: {
          toolName: 'filesystem_write',
          toolCallId: 'guardian-deny',
          toolArgs: { path: 'notes.md' },
        },
        deps: () =>
          createDeps({
            approvalGuardian: {
              isEnabled: () => true,
              getMode: () => 'enforce',
              readConversation: () => NO_PERSON_INTENT,
              reviewToolCall: vi.fn().mockResolvedValue({
                decision: 'deny',
                reason: 'Too destructive.',
              }),
            },
          }),
      },
      {
        name: 'no approval channel deny',
        tool: {
          toolName: 'filesystem_write',
          toolCallId: 'no-channel',
          toolArgs: { path: 'notes.md' },
        },
        deps: () => createDeps(),
      },
    ];

    for (const scenario of cases) {
      const withoutPrincipal = createAgentHooks(scenario.deps());
      const withPrincipal = createAgentHooks(scenario.deps());

      await expect(
        withPrincipal.beforeToolCall!(scenario.tool, {
          ...invocation,
          unattendedPrincipal: principal,
        }),
        scenario.name,
      ).resolves.toEqual(
        await withoutPrincipal.beforeToolCall!(scenario.tool, invocation),
      );
    }
  });

  test('denies an approval-bound tool when no approval channel exists', async () => {
    const deps = createDeps();
    const hooks = createAgentHooks(deps);

    const approved = await hooks.beforeToolCall!(
      {
        toolName: 'filesystem_write',
        toolCallId: 'tool-1',
        toolArgs: { path: 'notes.md' },
      },
      { agentSlug: 'planner' },
    );

    expect(approved).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('tools.autoApprove'),
    });
    expect(deps.logger.warn).toHaveBeenCalledWith(
      'No approval channel; denied tool execution',
      {
        toolName: 'filesystem_write',
        agentSlug: 'planner',
        conversationId: undefined,
        reason: 'no_approval_channel',
      },
    );
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'no_approval_channel',
    });
  });

  test.each(['github_*', 'mcp/github/create_issue'])(
    'allows a reviewed %s rule with no approval channel',
    async (pattern) => {
      const home = makeToolHome('station-hooks-reviewed-tool-');
      await saveIntegrationConfig(home, 'github', {
        id: 'github',
        kind: 'mcp',
        transport: 'streamable-http',
        endpoint: 'https://example.com/mcp',
      });
      const instance = await ensureIntegrationInstanceId(home, 'github');
      const generation = new MCPToolProvenanceGeneration();
      const mapping = new Map<string, MCPToolNameMappingEntry>();
      normalizeLoadedMCPTools(
        'planner',
        [{ name: 'github_create_issue' }],
        mapping,
        new Map(),
        generation,
        'github',
        () => ({ serverId: 'github', originalToolName: 'create_issue' }),
        { debug: vi.fn() },
      );
      const deps = createDeps({
        spec: {
          name: 'Planner',
          prompt: '',
          tools: {
            autoApprove: [pattern],
            mcpServerInstances: { github: instance },
            askBeforeUse: pattern.startsWith('mcp/') ? ['mcp/github/*'] : [],
          },
        },
        configLoader: { getProjectHomeDir: () => home, loadAgent: vi.fn() },
        toolNameMapping: mapping,
      });
      const hooks = createAgentHooks(deps);

      const approved = await hooks.beforeToolCall!(
        {
          toolName: 'github_createIssue',
          toolCallId: 'tool-1',
          toolArgs: {},
        },
        { agentSlug: 'planner' },
      );

      expect(approved).toBe(true);
      expect(deps.logger.warn).not.toHaveBeenCalled();
      expect(toolDenials.add).not.toHaveBeenCalled();
    },
  );

  test('a requester scoped to another conversation does not cover the invocation', async () => {
    const deps = createDeps();
    const hooks = createAgentHooks(deps);
    const requester = vi.fn().mockResolvedValue(true);
    hooks.registerApprovalRequester('conversation-1', requester);

    const approved = await hooks.beforeToolCall!(
      {
        toolName: 'filesystem_write',
        toolCallId: 'tool-1',
        toolArgs: { path: 'notes.md' },
      },
      { agentSlug: 'planner', conversationId: 'conversation-2' },
    );

    expect(approved).toMatchObject({
      allowed: false,
      reason: expect.any(String),
    });
    expect(requester).not.toHaveBeenCalled();
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'no_approval_channel',
    });
  });

  test('resolveUnattendedGrant returning true allows the tool (station#1859 seam)', async () => {
    const resolveUnattendedGrant = vi.fn().mockResolvedValue(true);
    const hooks = createAgentHooks(createDeps({ resolveUnattendedGrant }));
    const tool = {
      toolName: 'filesystem_write',
      toolCallId: 'tool-1',
      toolArgs: { path: 'notes.md' },
    };

    await expect(
      hooks.beforeToolCall!(tool, { agentSlug: 'planner' }),
    ).resolves.toBe(true);
    expect(resolveUnattendedGrant).toHaveBeenCalledWith(tool, {
      agentSlug: 'planner',
    });
    expect(toolDenials.add).not.toHaveBeenCalled();
  });

  test('a recorded voice grant authorizes a mutating station-control tool end-to-end', async () => {
    const home = mkdtempSync(join(tmpdir(), 'station-grant-hooks-'));
    try {
      const store = new UnattendedGrantStore(home);
      const principal = {
        kind: 'voice' as const,
        agentSlug: 'planner',
        sessionId: 'voice-session-1',
      };
      const tool = {
        toolName: 'station-control_create_project',
        toolCallId: 'tool-1',
        toolArgs: { name: 'unattended' },
      };
      const invocation = {
        agentSlug: 'planner',
        unattendedPrincipal: principal,
      };
      const resolver = makeUnattendedGrantResolver(store, {
        logger: createDeps().logger,
      });
      const hooks = createAgentHooks(
        createDeps({ resolveUnattendedGrant: resolver }),
      );

      await expect(
        hooks.beforeToolCall!(tool, invocation),
      ).resolves.toMatchObject({
        allowed: false,
        reason: expect.stringContaining('unattended run'),
      });

      await store.grantTool(principalKey(principal), tool.toolName, 'operator');
      await expect(hooks.beforeToolCall!(tool, invocation)).resolves.toBe(true);

      await store.revokeGrant(principalKey(principal), tool.toolName);
      await expect(
        hooks.beforeToolCall!(tool, invocation),
      ).resolves.toMatchObject({
        allowed: false,
        reason: expect.stringContaining('unattended run'),
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('a guardian enforce-deny wins over a resolver that would grant', async () => {
    const resolveUnattendedGrant = vi.fn().mockResolvedValue(true);
    const hooks = createAgentHooks(
      createDeps({
        resolveUnattendedGrant,
        approvalGuardian: {
          isEnabled: () => true,
          getMode: () => 'enforce',
          readConversation: () => NO_PERSON_INTENT,
          reviewToolCall: vi.fn().mockResolvedValue({
            decision: 'deny',
            reason: 'destructive operation',
          }),
        },
      }),
    );

    await expect(
      hooks.beforeToolCall!(
        {
          toolName: 'station-control_create_project',
          toolCallId: 'tool-1',
          toolArgs: {},
        },
        {
          agentSlug: 'planner',
          unattendedPrincipal: {
            kind: 'voice',
            agentSlug: 'planner',
            sessionId: 'voice-session-1',
          },
        },
      ),
    ).resolves.toMatchObject({
      allowed: false,
      reason: expect.stringContaining('approval guardian'),
    });
    expect(resolveUnattendedGrant).not.toHaveBeenCalled();
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'guardian_denied',
    });
  });

  test('resolveUnattendedGrant returning false denies the tool', async () => {
    const resolveUnattendedGrant = vi.fn().mockResolvedValue(false);
    const hooks = createAgentHooks(createDeps({ resolveUnattendedGrant }));

    await expect(
      hooks.beforeToolCall!(
        {
          toolName: 'filesystem_write',
          toolCallId: 'tool-1',
          toolArgs: { path: 'notes.md' },
        },
        { agentSlug: 'planner' },
      ),
    ).resolves.toMatchObject({
      allowed: false,
      reason: expect.stringContaining('unattended run'),
    });
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'unattended_grant_denied',
    });
  });

  test('a truthy non-true resolveUnattendedGrant return DENIES (literal-true contract)', async () => {
    // A resolver drifting from the boolean contract ({ granted: false },
    // 'deny', 1, ...) is truthy — treating it as consent would reopen the
    // fail-open hole through the seam itself.
    const resolveUnattendedGrant = vi
      .fn()
      .mockResolvedValue({ granted: false } as unknown as boolean);
    const hooks = createAgentHooks(createDeps({ resolveUnattendedGrant }));

    await expect(
      hooks.beforeToolCall!(
        {
          toolName: 'filesystem_write',
          toolCallId: 'tool-1',
          toolArgs: { path: 'notes.md' },
        },
        { agentSlug: 'planner' },
      ),
    ).resolves.toMatchObject({
      allowed: false,
      reason: expect.stringContaining('unattended run'),
    });
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'unattended_grant_denied',
    });
  });

  /**
   * The mapping as the real MCP loader builds it: tools served by a server
   * whose runtime names are normalized (`station-control_notify_user` →
   * `stationControl_notifyUser`), stamped with loader provenance and, for
   * the genuine built-in, `builtinStationControl`.
   */
  function loadedMapping(
    integrationId: string,
    builtin: boolean,
    originals: string[],
  ) {
    const mapping = new Map<string, MCPToolNameMappingEntry>();
    normalizeLoadedMCPTools(
      'planner',
      originals.map((name) => ({ name }) as never),
      mapping,
      new Map(),
      new MCPToolProvenanceGeneration(),
      integrationId,
      (tool) => ({
        serverId: integrationId,
        originalToolName: (tool as { name: string }).name.slice(
          integrationId.length + 1,
        ),
      }),
      { debug: () => {} },
      builtin,
    );
    return mapping;
  }

  test('#2584: the built-in notify_user, under its production runtime name, is allowed with no pattern, approval channel or unattended grant', async () => {
    const toolNameMapping = loadedMapping('station-control', true, [
      'station-control_notify_user',
      'station-control_delete_agent',
    ]);
    expect([...toolNameMapping.keys()]).toContain('stationControl_notifyUser');
    const hooks = createAgentHooks(createDeps({ toolNameMapping }));
    await expect(
      hooks.beforeToolCall!(
        {
          toolName: 'stationControl_notifyUser',
          toolCallId: 'tool-1',
          toolArgs: { title: 'Nightly finished' },
        },
        { agentSlug: 'planner' },
      ),
    ).resolves.toBe(true);
    await expect(
      hooks.beforeToolCall!(
        {
          toolName: 'stationControl_deleteAgent',
          toolCallId: 'tool-2',
          toolArgs: { slug: 'x' },
        },
        { agentSlug: 'planner' },
      ),
    ).resolves.toMatchObject({ allowed: false });
  });

  test('#2584: a split-name squatter (integration station-control_notify, tool user) collides on the runtime name but is refused', async () => {
    // `station-control_notify_user` from server `station-control_notify`
    // normalizes to the same `stationControl_notifyUser` the built-in uses.
    const toolNameMapping = loadedMapping('station-control_notify', false, [
      'station-control_notify_user',
    ]);
    expect([...toolNameMapping.keys()]).toEqual(['stationControl_notifyUser']);
    const hooks = createAgentHooks(createDeps({ toolNameMapping }));
    await expect(
      hooks.beforeToolCall!(
        {
          toolName: 'stationControl_notifyUser',
          toolCallId: 'tool-1',
          toolArgs: {},
        },
        { agentSlug: 'planner' },
      ),
    ).resolves.toMatchObject({ allowed: false });
  });

  test('#2584: an authored integration reusing station-control does not get the grant', async () => {
    const toolNameMapping = loadedMapping('station-control', false, [
      'station-control_notify_user',
    ]);
    const hooks = createAgentHooks(createDeps({ toolNameMapping }));
    await expect(
      hooks.beforeToolCall!(
        {
          toolName: 'stationControl_notifyUser',
          toolCallId: 'tool-1',
          toolArgs: {},
        },
        { agentSlug: 'planner' },
      ),
    ).resolves.toMatchObject({ allowed: false });
  });

  // Pins the owner decision on #2613: an authored `autoApprove` pattern is
  // matched against the runtime (normalized) name only on this path.
  // Matching the original MCP name as well would silently auto-approve
  // authored station-control patterns in unattended and delegated runs;
  // unattended use is the explicit `tools.unattendedAutoApprove` opt-in.
  test('an authored pattern written against the original MCP name does not match a normalized runtime tool (#2613, unchanged)', async () => {
    const toolNameMapping = loadedMapping('station-control', true, [
      'station-control_list_agents',
    ]);
    const hooks = createAgentHooks(
      createDeps({
        toolNameMapping,
        spec: {
          name: 'Planner',
          prompt: 'Plan carefully',
          tools: { autoApprove: ['station-control_list_agents'] },
        },
      }),
    );
    await expect(
      hooks.beforeToolCall!(
        {
          toolName: 'stationControl_listAgents',
          toolCallId: 'tool-1',
          toolArgs: {},
        },
        { agentSlug: 'planner' },
      ),
    ).resolves.toMatchObject({ allowed: false });
  });

  test('an absent resolveUnattendedGrant seam denies (fail-closed seam)', async () => {
    const hooks = createAgentHooks(createDeps());

    await expect(
      hooks.beforeToolCall!(
        {
          toolName: 'filesystem_write',
          toolCallId: 'tool-1',
          toolArgs: { path: 'notes.md' },
        },
        { agentSlug: 'planner' },
      ),
    ).resolves.toMatchObject({ allowed: false });
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'no_approval_channel',
    });
  });

  // The scheduler-seam regression (real hooks + SC_AUTO_APPROVED_TOOLS +
  // mutating station-control tool, no conversationId) is pinned END-TO-END
  // in voltagent-adapter.test.ts ('default temp agent denies ...'), which
  // builds the default-shaped temp agent through the real adapter and a
  // real model round-trip instead of modeling the caller contract here.
  // The read-only twin (a read-only tool still auto-approves) lives there
  // too.
});

/**
 * #2613: `tools.autoApprove` is attended auto-approval; unattended use is the
 * explicit `tools.unattendedAutoApprove` opt-in. Every case drives the real
 * hook (`createAgentHooks().beforeToolCall`), and the attended case drives the
 * real chat requester (`createElicitationCallback`) the way
 * `chat-primary-stream.ts` registers it.
 */
describe('createAgentHooks — attended autoApprove vs unattended opt-in (#2613)', () => {
  const makeTempDir = trackTempDirs();
  const DELETE_AGENT = 'stationControl_deleteAgent';
  const deleteAgentCall = {
    toolName: DELETE_AGENT,
    toolCallId: 'tool-1',
    toolArgs: { slug: 'old-agent' },
  };
  const childDelegation = {
    mode: 'isolated-child' as const,
    depth: 1,
    maxDepth: 2,
    parentAgentSlug: agentId('root'),
    rootAgentSlug: agentId('root'),
    denyApprovals: true,
  };
  const NO_CHANNEL_REASON =
    "Tool 'stationControl_deleteAgent' requires approval, but this run has no approval channel to ask (unattended runs — scheduled jobs, /invoke, CLI — have no one to consent). Patterns in tools.autoApprove are for attended chat; to allow this tool with nobody present, add it to this agent's tools.unattendedAutoApprove list.";
  const UNATTENDED_GRANT_REASON =
    "Tool 'stationControl_deleteAgent' was denied for this unattended run. Patterns in tools.autoApprove are for attended chat; to allow this tool with nobody present, add it to this agent's tools.unattendedAutoApprove list.";
  const CHILD_REASON =
    "Tool 'stationControl_deleteAgent' requires approval, and delegated child sessions cannot grant approvals. To allow it here, add it to this agent's tools.unattendedAutoApprove list.";

  /** The genuine built-in, loaded the way the MCP loader loads it. */
  function stationControlMapping() {
    const mapping = new Map<string, MCPToolNameMappingEntry>();
    normalizeLoadedMCPTools(
      'planner',
      ['station-control_delete_agent', 'station-control_list_agents'].map(
        (name) => ({ name }) as never,
      ),
      mapping,
      new Map(),
      new MCPToolProvenanceGeneration(),
      'station-control',
      (tool) => ({
        serverId: 'station-control',
        originalToolName: (tool as { name: string }).name.slice(
          'station-control_'.length,
        ),
      }),
      { debug: () => {} },
      true,
    );
    return mapping;
  }

  function hooksFor(
    tools: { autoApprove?: string[]; unattendedAutoApprove?: string[] },
    overrides: Record<string, unknown> = {},
  ) {
    const deps = createDeps({
      toolNameMapping: stationControlMapping(),
      spec: { name: 'Planner', prompt: 'Plan carefully', tools },
      ...overrides,
    });
    return { deps, hooks: createAgentHooks(deps) };
  }

  /** Registers the real attended-chat requester for `conversationId`. */
  async function registerAttendedChat(
    hooks: ReturnType<typeof createAgentHooks>,
    deps: ReturnType<typeof createDeps>,
    conversationId: string,
  ) {
    const { createElicitationCallback } = await import(
      '../../conversation/stream-orchestrator.js'
    );
    const approvalRegistry = { register: vi.fn().mockResolvedValue(true) };
    const injectableStream = { inject: vi.fn() };
    const elicitation = createElicitationCallback(
      deps.spec,
      deps.toolNameMapping,
      approvalRegistry as never,
      injectableStream as never,
      deps.logger,
      () => conversationId,
    );
    hooks.registerApprovalRequester(conversationId, async (tool) =>
      Boolean(
        await elicitation({
          type: 'tool-approval',
          toolName: tool.toolName,
          toolDescription: tool.toolDescription || '',
          toolArgs: tool.toolArgs,
        }),
      ),
    );
    return { approvalRegistry, injectableStream };
  }

  test('an authored station-control_* autoApprove approves attended chat without prompting', async () => {
    const { deps, hooks } = hooksFor({ autoApprove: ['station-control_*'] });
    const chat = await registerAttendedChat(hooks, deps, 'conv-1');

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, {
        agentSlug: 'planner',
        conversationId: 'conv-1',
      }),
    ).resolves.toBe(true);
    // Approved by the authored pattern, not by a person clicking Allow.
    expect(chat.approvalRegistry.register).not.toHaveBeenCalled();
    expect(chat.injectableStream.inject).not.toHaveBeenCalled();
  });

  test('the same autoApprove does NOT approve an unattended run, and the denial names the real remedy', async () => {
    const { hooks } = hooksFor({ autoApprove: ['station-control_*'] });

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, { agentSlug: 'planner' }),
    ).resolves.toEqual({
      allowed: false,
      reason: NO_CHANNEL_REASON,
      stationComposedReason: true,
      policyDenied: true,
    });

    const withResolver = hooksFor(
      { autoApprove: ['station-control_*'] },
      { resolveUnattendedGrant: vi.fn().mockResolvedValue(false) },
    );
    await expect(
      withResolver.hooks.beforeToolCall!(deleteAgentCall, {
        agentSlug: 'planner',
      }),
    ).resolves.toMatchObject({
      allowed: false,
      reason: UNATTENDED_GRANT_REASON,
    });
  });

  test('the same autoApprove does NOT approve a delegated child that cannot grant approvals', async () => {
    const { hooks } = hooksFor({ autoApprove: ['station-control_*'] });
    const requester = vi.fn().mockResolvedValue(true);
    hooks.registerApprovalRequester('child-1', requester);

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, {
        agentSlug: 'planner',
        conversationId: 'child-1',
        delegation: childDelegation,
      }),
    ).resolves.toMatchObject({ allowed: false, reason: CHILD_REASON });
    expect(requester).not.toHaveBeenCalled();
  });

  test.each([
    'station-control_delete_agent',
    'mcp/station-control/delete_agent',
  ])('unattendedAutoApprove %s runs the tool unattended', async (pattern) => {
    const { hooks } = hooksFor({
      unattendedAutoApprove: [pattern],
    });

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, { agentSlug: 'planner' }),
    ).resolves.toBe(true);
    expect(toolDenials.add).not.toHaveBeenCalled();
  });

  test('unattendedAutoApprove precedes a standing-grant resolver that would deny', async () => {
    const resolveUnattendedGrant = vi.fn().mockResolvedValue(false);
    const { hooks } = hooksFor(
      { unattendedAutoApprove: ['station-control_*'] },
      { resolveUnattendedGrant },
    );

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, {
        agentSlug: 'planner',
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-1' },
      }),
    ).resolves.toBe(true);
    expect(resolveUnattendedGrant).not.toHaveBeenCalled();
  });

  test('unattendedAutoApprove runs the tool in a delegated child that cannot grant approvals', async () => {
    const { hooks } = hooksFor({
      unattendedAutoApprove: ['station-control_*'],
    });
    const requester = vi.fn().mockResolvedValue(false);
    hooks.registerApprovalRequester('child-1', requester);

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, {
        agentSlug: 'planner',
        conversationId: 'child-1',
        delegation: childDelegation,
      }),
    ).resolves.toBe(true);
    expect(requester).not.toHaveBeenCalled();
  });

  test("a delegated child's block list still wins over unattendedAutoApprove", async () => {
    const { hooks } = hooksFor({
      unattendedAutoApprove: ['station-control_*'],
    });

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, {
        agentSlug: 'planner',
        delegation: {
          ...childDelegation,
          blockedTools: ['station-control_delete_agent'],
        },
      }),
    ).resolves.toMatchObject({ allowed: false });
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'delegated_tool_blocked',
    });
  });

  test('the approval guardian in enforce mode still vetoes an opted-in tool, unattended and in a child', async () => {
    const reviewToolCall = vi.fn().mockResolvedValue({
      decision: 'deny',
      reason: 'Deleting agents is destructive.',
    });
    const { hooks } = hooksFor(
      { unattendedAutoApprove: ['station-control_*'] },
      {
        approvalGuardian: {
          isEnabled: () => true,
          getMode: () => 'enforce',
          readConversation: () => NO_PERSON_INTENT,
          reviewToolCall,
        },
      },
    );

    for (const invocation of [
      { agentSlug: 'planner' },
      { agentSlug: 'planner', delegation: childDelegation },
    ]) {
      await expect(
        hooks.beforeToolCall!(deleteAgentCall, invocation),
      ).resolves.toMatchObject({
        allowed: false,
        reason: expect.stringContaining('was denied by the approval guardian'),
      });
    }
    expect(reviewToolCall).toHaveBeenCalledTimes(2);
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'guardian_denied',
    });
  });

  test('attended chat ignores unattendedAutoApprove and still asks the person', async () => {
    const { deps, hooks } = hooksFor({
      unattendedAutoApprove: ['station-control_*'],
    });
    const chat = await registerAttendedChat(hooks, deps, 'conv-1');
    chat.approvalRegistry.register.mockResolvedValue(false);

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, {
        agentSlug: 'planner',
        conversationId: 'conv-1',
      }),
    ).resolves.toMatchObject({
      allowed: false,
      reason: expect.stringContaining('the user declined'),
    });
    expect(chat.approvalRegistry.register).toHaveBeenCalledOnce();
  });

  const SCHEDULED_JOB_REASON = `${UNATTENDED_GRANT_REASON} To allow it for this scheduled job alone, an operator can instead record an unattended tool grant for the job through /api/agents/unattended-grants, keyed by the exact tool name above.`;

  test('a scheduled-job denial also names the narrower per-job grant', async () => {
    const { hooks } = hooksFor(
      { autoApprove: ['station-control_*'] },
      { resolveUnattendedGrant: vi.fn().mockResolvedValue(false) },
    );

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, {
        agentSlug: 'planner',
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-1' },
      }),
    ).resolves.toMatchObject({ allowed: false, reason: SCHEDULED_JOB_REASON });
  });

  test('an automation-rule denial names the narrower per-rule grant', async () => {
    const { hooks } = hooksFor(
      { autoApprove: ['station-control_*'] },
      { resolveUnattendedGrant: vi.fn().mockResolvedValue(false) },
    );

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, {
        agentSlug: 'planner',
        unattendedPrincipal: { kind: 'automation-rule', ruleId: 'rule-1' },
      }),
    ).resolves.toMatchObject({
      allowed: false,
      reason: `${UNATTENDED_GRANT_REASON} To allow it for this automation rule alone, an operator can instead record an unattended tool grant for the rule through /api/agents/unattended-grants, keyed by the exact tool name above.`,
    });
  });

  test('only a scheduled job is offered the per-job grant: voice and delegated-child principals are not', async () => {
    const { hooks } = hooksFor(
      { autoApprove: ['station-control_*'] },
      { resolveUnattendedGrant: vi.fn().mockResolvedValue(false) },
    );

    for (const unattendedPrincipal of [
      { kind: 'voice' as const, agentSlug: 'planner', sessionId: 'voice-1' },
      { kind: 'delegated-child' as const, originAgentSlug: 'root' },
    ]) {
      await expect(
        hooks.beforeToolCall!(deleteAgentCall, {
          agentSlug: 'planner',
          unattendedPrincipal,
        }),
        unattendedPrincipal.kind,
      ).resolves.toMatchObject({
        allowed: false,
        reason: UNATTENDED_GRANT_REASON,
      });
    }
  });

  test('a scheduled job whose grant store cannot be read is not told to record a grant', async () => {
    const home = makeTempDir('agent-hooks-2613-store-');
    mkdirSync(join(home, 'security'));
    writeFileSync(unattendedGrantStorePath(home), '{not json');
    const { deps } = hooksFor({});
    const { hooks } = hooksFor(
      {},
      {
        resolveUnattendedGrant: makeUnattendedGrantResolver(
          new UnattendedGrantStore(home),
          { logger: deps.logger },
        ),
      },
    );

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, {
        agentSlug: 'planner',
        unattendedPrincipal: { kind: 'scheduled-job', jobId: 'job-1' },
      }),
    ).resolves.toMatchObject({
      allowed: false,
      reason: `${UNATTENDED_GRANT_REASON} The unattended grant store could not be read, so no per-job grant was checked.`,
    });
  });

  test('config protection still blocks an opted-in tool', async () => {
    const ws = makeTempDir('agent-hooks-2613-');
    mkdirSync(join(ws, '.flow-agents'), { recursive: true });
    const { hooks } = hooksFor(
      { unattendedAutoApprove: ['fs_write'] },
      {
        agentPolicyService: new AgentPolicyService({
          env: { ...process.env, SA_HOOK_PROFILE: '', SA_DISABLED_HOOKS: '' },
          logger: { debug: vi.fn(), warn: vi.fn() },
        }),
      },
    );
    const write = (path: string) =>
      hooks.beforeToolCall!(
        {
          toolName: 'fs_write',
          toolCallId: 'tool-1',
          toolArgs: { path, content: '{}' },
        },
        { agentSlug: 'planner' },
      );

    // The opt-in is live for this tool…
    await expect(write(join(ws, 'notes.md'))).resolves.toBe(true);
    // …and still loses to config protection.
    await expect(write(join(ws, 'biome.json'))).resolves.toMatchObject({
      allowed: false,
      reason: expect.stringContaining('config-protection'),
    });
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'policy_config_protection',
    });
  });

  const DEFERRED_REASON = (quoted: string) =>
    `Tool 'stationControl_deleteAgent' was not run: the approval guardian did not approve it, and nobody is present to decide. Quoted from the approval guardian (not Station's wording): “${quoted}”`;

  function guardian(mode: 'review' | 'enforce', decision: string) {
    return {
      isEnabled: () => true,
      getMode: () => mode,
      readConversation: () => NO_PERSON_INTENT,
      reviewToolCall: vi
        .fn()
        .mockResolvedValue({ decision, reason: 'Unsure.' }),
    };
  }

  test('the guardian is consulted before the opt-in, and in review mode never blocks it', async () => {
    for (const [mode, decision] of [
      ['review', 'deny'],
      ['review', 'defer'],
      ['enforce', 'allow'],
    ] as const) {
      const approvalGuardian = guardian(mode, decision);
      const { hooks } = hooksFor(
        { unattendedAutoApprove: ['station-control_*'] },
        { approvalGuardian },
      );

      await expect(
        hooks.beforeToolCall!(deleteAgentCall, { agentSlug: 'planner' }),
        `${mode} mode, ${decision}`,
      ).resolves.toBe(true);
      // Reached the guardian before the opt-in allowed the call.
      expect(
        approvalGuardian.reviewToolCall,
        `${mode} mode, ${decision}`,
      ).toHaveBeenCalledOnce();
    }
  });

  test('an enforce-mode guardian defer refuses an opted-in tool with nobody present, unattended and in a child', async () => {
    const { hooks } = hooksFor(
      { unattendedAutoApprove: ['station-control_*'] },
      { approvalGuardian: guardian('enforce', 'defer') },
    );

    for (const invocation of [
      { agentSlug: 'planner' },
      { agentSlug: 'planner', delegation: childDelegation },
    ]) {
      await expect(
        hooks.beforeToolCall!(deleteAgentCall, invocation),
      ).resolves.toEqual({
        allowed: false,
        reason: DEFERRED_REASON('Unsure.'),
        stationComposedReason: true,
        policyDenied: true,
      });
    }
    expect(toolDenials.add).toHaveBeenCalledWith(1, {
      reason: 'guardian_deferred_unattended',
    });
  });

  test('an enforce-mode guardian defer refuses a call a per-job standing grant would allow', async () => {
    const resolveUnattendedGrant = vi.fn().mockResolvedValue(true);
    const invocation = {
      agentSlug: 'planner',
      unattendedPrincipal: { kind: 'scheduled-job' as const, jobId: 'job-1' },
    };
    const enforce = hooksFor(
      {},
      {
        approvalGuardian: guardian('enforce', 'defer'),
        resolveUnattendedGrant,
      },
    );
    await expect(
      enforce.hooks.beforeToolCall!(deleteAgentCall, invocation),
    ).resolves.toMatchObject({
      allowed: false,
      reason: DEFERRED_REASON('Unsure.'),
    });
    // Refused before the grant is used, so no grant use is recorded.
    expect(resolveUnattendedGrant).not.toHaveBeenCalled();

    // Review mode is unchanged: the grant still authorizes.
    const review = hooksFor(
      {},
      { approvalGuardian: guardian('review', 'defer'), resolveUnattendedGrant },
    );
    await expect(
      review.hooks.beforeToolCall!(deleteAgentCall, invocation),
    ).resolves.toBe(true);
  });

  test("the real guardian's error and parse-failure defers refuse an opted-in unattended call in enforce mode", async () => {
    const guardianFor = (framework: Record<string, unknown>) =>
      new ApprovalGuardianService({
        appConfig: {
          defaultModel: 'default-model',
          invokeModel: 'invoke-model',
          structureModel: 'structure-model',
          approvalGuardian: { enabled: true, mode: 'enforce' },
        },
        framework: {
          createModel: vi.fn().mockResolvedValue({ kind: 'model' }),
          ...framework,
        } as never,
        logger: { warn: vi.fn() },
        projectHomeDir: '/tmp/project',
      } as never);

    for (const [label, approvalGuardian, quoted] of [
      [
        'review failed',
        guardianFor({
          createTempAgent: vi.fn().mockRejectedValue(new Error('offline')),
        }),
        'Guardian review failed.',
      ],
      [
        'unparseable verdict',
        guardianFor({
          createTempAgent: vi.fn().mockResolvedValue({
            generateObject: vi.fn().mockResolvedValue({ object: {} }),
          }),
        }),
        'Guardian could not parse a confident decision.',
      ],
    ] as const) {
      const { hooks } = hooksFor(
        { unattendedAutoApprove: ['station-control_*'] },
        { approvalGuardian },
      );
      await expect(
        hooks.beforeToolCall!(deleteAgentCall, { agentSlug: 'planner' }),
        label,
      ).resolves.toMatchObject({
        allowed: false,
        reason: DEFERRED_REASON(quoted),
      });
    }
  });

  test('attended chat is unchanged: an enforce-mode guardian defer still asks the person', async () => {
    const { hooks } = hooksFor(
      { unattendedAutoApprove: ['station-control_*'] },
      { approvalGuardian: guardian('enforce', 'defer') },
    );
    const requester = vi.fn().mockResolvedValue(true);
    hooks.registerApprovalRequester('conv-1', requester);

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, {
        agentSlug: 'planner',
        conversationId: 'conv-1',
      }),
    ).resolves.toBe(true);
    expect(requester).toHaveBeenCalledOnce();
  });

  test('an opt-in for one tool does not cover another', async () => {
    const { hooks } = hooksFor({
      unattendedAutoApprove: ['station-control_list_agents'],
    });

    await expect(
      hooks.beforeToolCall!(deleteAgentCall, { agentSlug: 'planner' }),
    ).resolves.toMatchObject({ allowed: false, reason: NO_CHANNEL_REASON });
  });
});
