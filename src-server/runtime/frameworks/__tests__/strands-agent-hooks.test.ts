import type { AgentSpec } from '@kontourai/station-contracts/agent';
import {
  AfterInvocationEvent,
  AfterToolCallEvent,
  Agent,
  type BaseModelConfig,
  BeforeToolCallEvent,
  type Message,
  Model,
  ModelContentBlockDeltaEvent,
  ModelContentBlockStopEvent,
  ModelMessageStartEvent,
  ModelMessageStopEvent,
  ModelMetadataEvent,
  type ModelStreamEvent,
} from '@strands-agents/sdk';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import { createMCPToolProvenanceGeneration } from '../../../services/orchestration/mcp-tool-provenance.js';
import { createAgentHooks } from '../../agents/agent-hooks.js';
import { createStagedPreToolPolicyEvaluator } from '../../agents/pre-tool-policy.js';
import {
  createBuiltinVendedTool,
  createBuiltinVendedToolDef,
  getBuiltinVendedToolIdentity,
} from '../../tools/vended-tool-compat.js';
import type { IAgent, ToolCallDenial } from '../../types.js';
import { StrandsFramework } from '../strands-adapter.js';
import {
  bindStrandsInvocationContext,
  wireStrandsAgentHooks,
  wireStrandsToolGate,
} from '../strands-agent-hooks.js';
import { mapStrandsStreamEvent } from '../strands-stream-events.js';
import { createStrandsFunctionTools } from '../strands-tool-loader.js';

function createHooksRegistry() {
  const callbacks = new Map<any, any>();
  return {
    callbacks,
    addHook: vi.fn((eventType: any, callback: any) => {
      callbacks.set(eventType, callback);
    }),
  };
}

describe('wireStrandsAgentHooks', () => {
  test('the tool gate forwards the identity of the loaded built-in tool', async () => {
    const registry = createHooksRegistry();
    const beforeToolCall = vi.fn().mockResolvedValue(true);
    const tool = createBuiltinVendedTool(
      'agent-a',
      createBuiltinVendedToolDef('file-editor')!,
    )!;
    wireStrandsToolGate({
      strandsAgent: { addHook: registry.addHook } as any,
      hooks: { beforeToolCall },
      deniedToolCalls: new Map(),
      invocationCtx: { agentSlug: 'agent-a' },
      findBuiltinToolIdentity: (name) =>
        name === tool.name ? getBuiltinVendedToolIdentity(tool) : undefined,
    });
    await registry.callbacks.get(BeforeToolCallEvent)({
      toolUse: { name: tool.name, toolUseId: 'tool-1', input: {} },
    });
    expect(beforeToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ builtin: { integrationId: 'file-editor' } }),
      expect.anything(),
    );
  });
  test('marks denied tool calls and forwards after-tool hooks', async () => {
    const registry = createHooksRegistry();
    const deniedToolCalls = new Map<string, ToolCallDenial>();
    const afterToolCall = vi.fn();

    wireStrandsAgentHooks({
      strandsAgent: { addHook: registry.addHook } as any,
      hooks: {
        beforeToolCall: vi.fn().mockResolvedValue(false),
        afterToolCall,
      },
      deniedToolCalls,
      invocationCtx: {
        agentSlug: 'agent-a',
        conversationId: 'conv-1',
        userId: 'user-1',
      },
      memoryAdapter: {
        getMessages: vi.fn().mockResolvedValue([]),
        addMessage: vi.fn(),
      } as any,
      logger: { info: vi.fn(), error: vi.fn() },
      resolvedModel: 'anthropic.test',
      getLastStreamUsage: () => null,
    });

    await registry.callbacks.get(BeforeToolCallEvent)({
      toolUse: { name: 'read_file', toolUseId: 'tool-1', input: { path: 'a' } },
    });
    registry.callbacks.get(AfterToolCallEvent)({
      toolUse: { name: 'read_file', toolUseId: 'tool-1', input: { path: 'a' } },
      result: { content: { ok: true } },
    });

    expect(deniedToolCalls.has('tool-1')).toBe(true);
    expect(afterToolCall).toHaveBeenCalledWith(
      {
        toolName: 'read_file',
        toolCallId: 'tool-1',
        toolArgs: { path: 'a' },
      },
      {
        output: { ok: true },
        error: undefined,
      },
      {
        agentSlug: 'agent-a',
        conversationId: 'conv-1',
        userId: 'user-1',
      },
    );
  });

  test('forwards exact loader provenance and raw arguments/result content without publishing it', () => {
    const registry = createHooksRegistry();
    const generation = createMCPToolProvenanceGeneration();
    const provenance = generation.mint({
      serverId: 'github',
      originalToolName: 'create_issue',
      runtimeName: 'github_createIssue',
      integrationId: 'github',
    });
    const afterToolCall = vi.fn();
    wireStrandsAgentHooks({
      strandsAgent: { addHook: registry.addHook } as any,
      hooks: { afterToolCall },
      deniedToolCalls: new Map(),
      invocationCtx: { agentSlug: 'agent-a' },
      memoryAdapter: { getMessages: vi.fn(), addMessage: vi.fn() } as any,
      logger: { info: vi.fn(), error: vi.fn() },
      resolvedModel: 'anthropic.test',
      getLastStreamUsage: () => null,
      findMCPToolProvenance: (runtimeName) =>
        runtimeName === 'github_createIssue' ? provenance : undefined,
    });
    const args = { owner: 'kontourai', repo: 'station', title: 'Issue' };
    const content = [{ type: 'text', text: '{"id":"1"}' }];

    registry.callbacks.get(AfterToolCallEvent)({
      toolUse: {
        name: 'github_createIssue',
        toolUseId: 'tool-provenance',
        input: args,
      },
      result: { content },
    });

    const [context, result] = afterToolCall.mock.calls[0];
    expect(context.mcp?.provenance).toBe(provenance);
    expect(context.mcp?.trustedArguments).toBe(args);
    expect(result.mcp?.trustedContent).toBe(content);
    expect(JSON.stringify({ context, result })).not.toContain(
      'mcp-tool-loader-provenance',
    );
  });

  test('marks a ToolCallDenial result as denied — the object is truthy (station#1834)', async () => {
    const registry = createHooksRegistry();
    const deniedToolCalls = new Map<string, ToolCallDenial>();

    wireStrandsAgentHooks({
      strandsAgent: { addHook: registry.addHook } as any,
      hooks: {
        beforeToolCall: vi.fn().mockResolvedValue({
          allowed: false,
          reason: 'No approval channel for this unattended run.',
        }),
      },
      deniedToolCalls,
      invocationCtx: { agentSlug: 'agent-a', conversationId: 'conv-1' },
      memoryAdapter: {
        getMessages: vi.fn().mockResolvedValue([]),
        addMessage: vi.fn(),
      } as any,
      logger: { info: vi.fn(), error: vi.fn() },
      resolvedModel: 'anthropic.test',
      getLastStreamUsage: () => null,
    });

    await registry.callbacks.get(BeforeToolCallEvent)({
      toolUse: { name: 'write_file', toolUseId: 'tool-2', input: {} },
    });

    // archive#3091: the map now carries the full structured denial (not
    // just its reason string) so a `policyDenied` marker can ride along.
    // This particular denial is a mocked hand-set object with no marker —
    // pinned absent here for contrast with the REAL-policy test below.
    expect(deniedToolCalls.get('tool-2')).toEqual({
      allowed: false,
      reason: 'No approval channel for this unattended run.',
    });
  });

  test('a REAL pre-tool-policy denial carries `policyDenied: true` through wireStrandsToolGate (station#3091)', async () => {
    const registry = createHooksRegistry();
    const deniedToolCalls = new Map<string, ToolCallDenial>();
    // The REAL staged evaluator — not a hand-set `{allowed:false, reason}` —
    // so this test proves the marker set by pre-tool-policy.ts's deny()
    // actually reaches the map wireStrandsToolGate populates.
    const evaluatePolicy = createStagedPreToolPolicyEvaluator({
      spec: { name: 'agent-a' } as any,
      toolNameMapping: new Map(),
      isGranted: () => false,
      logger: { info: vi.fn(), warn: vi.fn() },
    });

    wireStrandsToolGate({
      strandsAgent: { addHook: registry.addHook } as any,
      hooks: {
        beforeToolCall: (tool, invocation) =>
          evaluatePolicy(tool, invocation, { interaction: 'managed' }).then(
            (decision) =>
              decision.behavior === 'deny' ? decision.denial : true,
          ),
      },
      deniedToolCalls,
      invocationCtx: { agentSlug: 'agent-a' },
    });

    await registry.callbacks.get(BeforeToolCallEvent)({
      toolUse: { name: 'write_file', toolUseId: 'tool-real', input: {} },
    });

    expect(deniedToolCalls.get('tool-real')).toMatchObject({
      allowed: false,
      policyDenied: true,
    });
  });

  test('a gate denial surfaces through the REAL FunctionTool as a status:error result carrying the reason (station#1834)', async () => {
    const registry = createHooksRegistry();
    const deniedToolCalls = new Map<string, ToolCallDenial>();
    const execute = vi.fn();
    const reason =
      "Tool 'write_file' requires approval, but this run has no approval channel to ask (unattended runs — scheduled jobs, /invoke, CLI — have no one to consent). Patterns in tools.autoApprove are for attended chat; to allow this tool with nobody present, add it to this agent's tools.unattendedAutoApprove list.";

    wireStrandsToolGate({
      strandsAgent: { addHook: registry.addHook } as any,
      hooks: {
        beforeToolCall: vi.fn().mockResolvedValue({ allowed: false, reason }),
      },
      deniedToolCalls,
      invocationCtx: { agentSlug: 'default' },
    });
    const [tool] = createStrandsFunctionTools(
      [
        { name: 'write_file', description: 'Write', parameters: {}, execute },
      ] as any,
      deniedToolCalls,
    );

    // The gate records the denial for this toolUseId...
    await registry.callbacks.get(BeforeToolCallEvent)({
      toolUse: { name: 'write_file', toolUseId: 'tool-9', input: {} },
    });
    // ...and the REAL SDK FunctionTool.stream() surfaces it as an error
    // ToolResultBlock (not the old fabricated success string).
    const generator = (tool as any).stream({
      toolUse: { toolUseId: 'tool-9', name: 'write_file', input: {} },
    });
    let iter = await generator.next();
    while (!iter.done) {
      iter = await generator.next();
    }
    const resultBlock = iter.value as {
      status?: string;
      error?: Error;
      content?: Array<{ text?: string }>;
    };

    expect(resultBlock.status).toBe('error');
    expect(resultBlock.error?.message).toBe(reason);
    expect(
      resultBlock.content?.map((block) => block.text).join('\n'),
    ).toContain('no approval channel');
    expect(execute).not.toHaveBeenCalled();
  });

  // archive#3091: the FULL carrying seam for one real denial — a REAL
  // pre-tool-policy deny() → the REAL Strands SDK's error-wrapping
  // (wireStrandsToolGate + the real FunctionTool) → mapStrandsStreamEvent,
  // the exact function that produces what goes out over SSE. Nothing here
  // is a hand-set prop; every layer is the real production code.
  test('a REAL policy denial reaches the runtime tool-result chunk with `policyDenied: true` and the reason (station#3091)', async () => {
    const registry = createHooksRegistry();
    const deniedToolCalls = new Map<string, ToolCallDenial>();
    const execute = vi.fn();
    const evaluatePolicy = createStagedPreToolPolicyEvaluator({
      spec: { name: 'agent-a' } as any,
      toolNameMapping: new Map(),
      isGranted: () => false,
      logger: { info: vi.fn(), warn: vi.fn() },
    });

    wireStrandsToolGate({
      strandsAgent: { addHook: registry.addHook } as any,
      hooks: {
        beforeToolCall: (tool, invocation) =>
          evaluatePolicy(tool, invocation, { interaction: 'managed' }).then(
            (decision) =>
              decision.behavior === 'deny' ? decision.denial : true,
          ),
      },
      deniedToolCalls,
      invocationCtx: { agentSlug: 'agent-a' },
    });
    const [tool] = createStrandsFunctionTools(
      [
        { name: 'write_file', description: 'Write', parameters: {}, execute },
      ] as any,
      deniedToolCalls,
    );

    await registry.callbacks.get(BeforeToolCallEvent)({
      toolUse: { name: 'write_file', toolUseId: 'tool-real-2', input: {} },
    });
    const generator = (tool as any).stream({
      toolUse: { toolUseId: 'tool-real-2', name: 'write_file', input: {} },
    });
    let iter = await generator.next();
    while (!iter.done) {
      iter = await generator.next();
    }
    const resultBlock = iter.value as {
      toolUseId: string;
      status: string;
      error?: Error;
      content: unknown;
    };

    // Feed the REAL ToolResultBlock's own fields into the exact function
    // that produces what goes out over SSE — `result` here is the SDK's
    // `toolResultEvent.result` shape, not a hand-built stand-in.
    const chunk = mapStrandsStreamEvent({
      type: 'toolResultEvent',
      result: {
        toolUseId: resultBlock.toolUseId,
        status: resultBlock.status,
        error: resultBlock.error,
        content: resultBlock.content,
      },
    } as never);

    expect(chunk).toMatchObject({
      type: 'tool-result',
      toolCallId: 'tool-real-2',
      policyDenied: true,
      error: expect.stringContaining('no approval channel'),
    });
  });

  // archive#3113: the twin of the test above for an ORDINARY (non-policy)
  // failure — a real tool `execute` throws, the REAL Strands SDK wraps it as
  // a status:'error' ToolResultBlock (no gate involved, no `deniedToolCalls`
  // entry), and `mapStrandsStreamEvent` — the exact function that produces
  // what goes out over SSE — must render it as truthfully failed WITHOUT
  // `policyDenied` and WITHOUT leaking the thrown error's own (here,
  // remote-shaped) message.
  test('a REAL ordinary tool failure reaches the runtime tool-result chunk as failed, not policy-denied, with a redacted message (station#3113)', async () => {
    const canary = 'remote-shaped-tool-failure-canary';
    const deniedToolCalls = new Map<string, ToolCallDenial>();
    const [tool] = createStrandsFunctionTools(
      [
        {
          name: 'flaky_tool',
          description: 'Always fails',
          parameters: {},
          execute: async () => {
            throw new Error(canary);
          },
        },
      ] as any,
      deniedToolCalls,
    );

    const generator = (tool as any).stream({
      toolUse: { toolUseId: 'tool-ordinary-1', name: 'flaky_tool', input: {} },
    });
    let iter = await generator.next();
    while (!iter.done) {
      iter = await generator.next();
    }
    const resultBlock = iter.value as {
      toolUseId: string;
      status: string;
      error?: Error;
      content: unknown;
    };

    // Tripwire on the REAL SDK's own error-wrapping shape (mirrors the
    // policy-denial test above): if this ever stops matching, the fix's
    // assumption about how Strands surfaces a thrown tool error is stale.
    expect(resultBlock.status).toBe('error');
    expect(resultBlock.error?.message).toBe(canary);

    const chunk = mapStrandsStreamEvent({
      type: 'toolResultEvent',
      result: {
        toolUseId: resultBlock.toolUseId,
        status: resultBlock.status,
        error: resultBlock.error,
        content: resultBlock.content,
      },
    } as never);

    expect(chunk).toMatchObject({
      type: 'tool-result',
      toolCallId: 'tool-ordinary-1',
      error: 'Tool call failed.',
    });
    expect((chunk as { policyDenied?: unknown }).policyDenied).toBeUndefined();
    expect(JSON.stringify(chunk)).not.toContain(canary);
  });

  // archive#1834 round 4 (delta-3 HIGH): a tool-planted look-alike context in
  // the tool-writable invocationState bag must not redirect memory sync or
  // afterInvocation to another conversation/user.
  test('memory sync and afterInvocation ignore a spoofed in-bag context and use the bound one', async () => {
    const registry = createHooksRegistry();
    const memoryAdapter = {
      getMessages: vi.fn().mockResolvedValue([]),
      addMessage: vi.fn().mockResolvedValue(undefined),
    };
    const afterInvocation = vi.fn().mockResolvedValue(undefined);

    wireStrandsAgentHooks({
      strandsAgent: { addHook: registry.addHook } as any,
      hooks: { afterInvocation },
      deniedToolCalls: new Map<string, ToolCallDenial>(),
      invocationCtx: { agentSlug: 'agent-a' },
      memoryAdapter: memoryAdapter as any,
      logger: { info: vi.fn(), error: vi.fn() },
      resolvedModel: 'anthropic.test',
      getLastStreamUsage: () => ({ promptTokens: 3, completionTokens: 2 }),
    });

    // The wrapper binds the trusted context by state-object identity...
    const invocationState: Record<string, unknown> = {};
    bindStrandsInvocationContext(invocationState, {
      agentSlug: 'agent-a',
      conversationId: 'conv-1',
      userId: 'user-1',
    });
    // ...and a hostile tool plants a look-alike key INTO the bag, trying to
    // redirect the sync target to another conversation/user.
    invocationState.stationInvocationContext = {
      agentSlug: 'agent-a',
      conversationId: 'conv-2',
      userId: 'attacker',
    };

    await registry.callbacks.get(AfterInvocationEvent)({
      agent: {
        messages: [{ role: 'assistant', content: [{ text: 'hello' }] }],
      },
      invocationState,
    });

    expect(memoryAdapter.getMessages).toHaveBeenCalledWith('user-1', 'conv-1');
    expect(afterInvocation).toHaveBeenCalledWith(
      expect.objectContaining({
        invocation: expect.objectContaining({
          conversationId: 'conv-1',
          userId: 'user-1',
        }),
      }),
    );
  });

  test('syncs messages and forwards usage on invocation completion', async () => {
    const registry = createHooksRegistry();
    const memoryAdapter = {
      getMessages: vi.fn().mockResolvedValue([]),
      addMessage: vi.fn().mockResolvedValue(undefined),
    };
    const afterInvocation = vi.fn().mockResolvedValue(undefined);

    wireStrandsAgentHooks({
      strandsAgent: { addHook: registry.addHook } as any,
      hooks: { afterInvocation },
      deniedToolCalls: new Map<string, ToolCallDenial>(),
      invocationCtx: {
        agentSlug: 'agent-a',
        conversationId: 'conv-1',
        userId: 'user-1',
      },
      memoryAdapter: memoryAdapter as any,
      logger: { info: vi.fn(), error: vi.fn() },
      resolvedModel: 'anthropic.test',
      getLastStreamUsage: () => ({ promptTokens: 3, completionTokens: 2 }),
    });

    await registry.callbacks.get(AfterInvocationEvent)({
      agent: {
        messages: [{ role: 'assistant', content: [{ text: 'hello' }] }],
      },
    });

    expect(memoryAdapter.getMessages).toHaveBeenCalledWith('user-1', 'conv-1');
    expect(memoryAdapter.addMessage).toHaveBeenCalledTimes(1);
    expect(afterInvocation).toHaveBeenCalledWith({
      invocation: {
        agentSlug: 'agent-a',
        conversationId: 'conv-1',
        userId: 'user-1',
      },
      usage: {
        promptTokens: 3,
        completionTokens: 2,
      },
      toolCallCount: 0,
    });
  });
});

/** Answers with text and reports no usage, or fails mid-stream. */
class ScriptedModel extends Model {
  constructor(private readonly fail: boolean) {
    super();
  }
  updateConfig(_config: BaseModelConfig): void {}
  getConfig(): BaseModelConfig {
    return { modelId: 'scripted-no-usage' };
  }
  async *stream(_messages: Message[]): AsyncIterable<ModelStreamEvent> {
    yield new ModelMessageStartEvent({
      type: 'modelMessageStartEvent',
      role: 'assistant',
    });
    if (this.fail) throw new Error('model stream failed');
    yield new ModelContentBlockDeltaEvent({
      type: 'modelContentBlockDeltaEvent',
      delta: { type: 'textDelta', text: 'Done.' },
    });
    yield new ModelContentBlockStopEvent({
      type: 'modelContentBlockStopEvent',
    });
    yield new ModelMessageStopEvent({
      type: 'modelMessageStopEvent',
      stopReason: 'endTurn',
    });
  }
}

describe('Strands turns a model reported no usage for (#5390)', () => {
  /** A real SDK agent wired to the real Station hooks and a stats store. */
  function strandsTurn(fail: boolean) {
    let metadata: Record<string, unknown> = {};
    const store = {
      getConversation: vi.fn(async () => ({ resourceId: 'agent-a', metadata })),
      getMessages: vi.fn().mockResolvedValue([]),
      addMessage: vi.fn().mockResolvedValue(undefined),
      updateConversation: vi.fn(
        async (_id: string, update: { metadata: Record<string, unknown> }) => {
          metadata = update.metadata;
        },
      ),
      removeLastMessage: vi.fn().mockResolvedValue(undefined),
    };
    const logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    };
    const hooks = createAgentHooks({
      spec: { name: 'Agent A', prompt: 'Help.' },
      appConfig: { defaultModel: 'scripted-no-usage' },
      configLoader: { loadAgent: vi.fn().mockResolvedValue({}) },
      agentFixedTokens: new Map(),
      memoryAdapters: new Map([['agent-a', store]]),
      toolNameMapping: new Map(),
      logger,
    } as any);
    const agent = new Agent({ model: new ScriptedModel(fail), printer: false });
    wireStrandsAgentHooks({
      strandsAgent: agent,
      hooks,
      deniedToolCalls: new Map(),
      invocationCtx: {
        agentSlug: 'agent-a',
        conversationId: 'conv-1',
        userId: 'user-1',
      },
      memoryAdapter: store as any,
      logger,
      resolvedModel: 'scripted-no-usage',
      getLastStreamUsage: () => null,
    });
    return { agent, store, stats: () => metadata.stats as any };
  }

  test('an answered turn counts once, with no token counts', async () => {
    const turn = strandsTurn(false);
    await turn.agent.invoke('hello');
    expect(turn.stats()).toMatchObject({ turns: 1, toolCalls: 0 });
    expect(turn.stats()).not.toHaveProperty('inputTokens');
  });

  test('a turn whose stream failed is not counted', async () => {
    const turn = strandsTurn(true);
    await expect(turn.agent.invoke('hello')).rejects.toThrow(
      'model stream failed',
    );
    expect(turn.store.updateConversation).not.toHaveBeenCalled();
    expect(turn.stats()).toBeUndefined();
  });
});

/** Answers with text and reports the next scripted usage, or none. */
class UsageModel extends Model {
  constructor(
    private readonly usages: Array<
      { inputTokens: number; outputTokens: number } | undefined
    >,
  ) {
    super();
  }
  updateConfig(_config: BaseModelConfig): void {}
  getConfig(): BaseModelConfig {
    return { modelId: 'scripted-usage' };
  }
  async *stream(_messages: Message[]): AsyncIterable<ModelStreamEvent> {
    const usage = this.usages.shift();
    yield new ModelMessageStartEvent({
      type: 'modelMessageStartEvent',
      role: 'assistant',
    });
    yield new ModelContentBlockDeltaEvent({
      type: 'modelContentBlockDeltaEvent',
      delta: { type: 'textDelta', text: 'Done.' },
    });
    yield new ModelContentBlockStopEvent({
      type: 'modelContentBlockStopEvent',
    });
    yield new ModelMessageStopEvent({
      type: 'modelMessageStopEvent',
      stopReason: 'endTurn',
    });
    if (usage)
      yield new ModelMetadataEvent({
        type: 'modelMetadataEvent',
        usage: {
          ...usage,
          totalTokens: usage.inputTokens + usage.outputTokens,
        },
      });
  }
}

describe('Strands usage each invocation path hands the after-invocation hook (#5497)', () => {
  const makeTempDir = trackTempDirs();

  /** A registered Strands agent wired to the real adapter and hooks. */
  async function registeredAgent(model: UsageModel) {
    const framework = new StrandsFramework();
    vi.spyOn(
      framework as unknown as { buildManagedModel: () => Promise<unknown> },
      'buildManagedModel',
    ).mockResolvedValue({ model, resolvedModel: 'scripted-usage' });
    vi.spyOn(framework, 'loadTools').mockResolvedValue([]);
    const afterInvocation = vi.fn().mockResolvedValue(undefined);
    const projectHomeDir = makeTempDir('station-strands-usage-');
    const bundle = await framework.createAgent(
      'assistant',
      { name: 'assistant', prompt: 'Answer briefly.' } as AgentSpec,
      { appConfig: {} as never, projectHomeDir, hooks: { afterInvocation } },
      {
        processedPrompt: 'Answer briefly.',
        memoryAdapter: new FileMemoryAdapter({ projectHomeDir }),
        logger: {
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
          debug: vi.fn(),
        },
      } as never,
    );
    const usages = () =>
      afterInvocation.mock.calls.map(([event]) => event.usage ?? null);
    return { agent: bundle.agent, usages };
  }

  async function stream(agent: IAgent, input: string) {
    const result = await agent.streamText(input);
    for await (const _chunk of result.fullStream) {
      // drain
    }
  }

  test('generateText after streamText reports its own usage, not the stream before it', async () => {
    const turn = await registeredAgent(
      new UsageModel([
        { inputTokens: 100, outputTokens: 50 },
        { inputTokens: 7, outputTokens: 3 },
      ]),
    );
    await stream(turn.agent, 'first');
    const generated = await turn.agent.generateText('second');

    expect(generated.usage).toMatchObject({
      promptTokens: 7,
      completionTokens: 3,
    });
    expect(turn.usages()).toEqual([
      { promptTokens: 100, completionTokens: 50 },
      { promptTokens: 7, completionTokens: 3 },
    ]);
  });

  test('a generateText turn that reports no usage does not inherit the previous stream', async () => {
    const turn = await registeredAgent(
      new UsageModel([{ inputTokens: 100, outputTokens: 50 }, undefined]),
    );
    await stream(turn.agent, 'first');
    await turn.agent.generateText('second');

    expect(turn.usages()[1]).not.toEqual({
      promptTokens: 100,
      completionTokens: 50,
    });
  });
});
