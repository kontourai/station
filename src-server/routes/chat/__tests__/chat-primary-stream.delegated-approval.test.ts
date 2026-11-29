/**
 * A delegate on Station's own engine asks the operator (owner decision
 * 2026-11-28). The Station-agent adapter relays each of its turns to `/chat`
 * for the delegate's Agent; the built-in Station Agent is addressed there as
 * `station` while its hooks are registered under the runtime key `default`.
 * This drives the REAL `streamPrimaryAgentChat` with the REAL hooks
 * (`createAgentHooks`) under that key, and the engine's tool call through
 * those hooks, so it fails if the turn registers no approval requester (the
 * call is then refused "no approval channel") or if the request is not the
 * relayed thread's pending request.
 */
import { EventEmitter } from 'node:events';
import type { AgentDelegationContext } from '@kontourai/station-contracts/agent';
import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { MonitoringEmitter } from '../../../monitoring/emitter.js';
import { createAgentHooks } from '../../../runtime/agents/agent-hooks.js';
import { captureRuntimeConfigurationLease } from '../../../runtime/plugins/runtime-configuration-lease.js';
import type { InvocationContext } from '../../../runtime/types.js';
import { streamPrimaryAgentChat } from '../chat-primary-stream.js';

const THREAD = 'thread-delegate-1';

const childContext = (
  extra: Partial<AgentDelegationContext> = {},
): AgentDelegationContext => ({
  mode: 'isolated-child',
  depth: 1,
  maxDepth: 2,
  parentAgentSlug: 'station' as AgentDelegationContext['parentAgentSlug'],
  parentConversationId: 'parent-conversation',
  rootAgentSlug: 'station' as AgentDelegationContext['rootAgentSlug'],
  rootConversationId: 'parent-conversation',
  ...extra,
});

describe('streamPrimaryAgentChat: a Station-engine delegate asks the operator', () => {
  let memory: Record<string, unknown>;

  const logger = () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  });

  /**
   * One relayed turn of the built-in Station Agent whose engine makes one
   * approval-bound tool call; returns what the hooks decided and what the
   * approval registry was asked to hold.
   */
  const relayedToolCall = async (delegation: AgentDelegationContext) => {
    const register = vi.fn().mockResolvedValue(true);
    const hooks = createAgentHooks({
      spec: {
        name: 'Station',
        prompt: '',
        tools: { mcpServers: [], autoApprove: [] },
      },
      appConfig: {} as never,
      configLoader: {
        loadIntegration: async () => {
          throw new Error('no integration definitions in this test');
        },
      } as never,
      agentFixedTokens: new Map(),
      memoryAdapters: new Map(),
      toolNameMapping: new Map(),
      logger: logger(),
    });
    const ctx = {
      // The built-in Agent has no `agentSpecs` entry, as in production.
      agentSpecs: new Map(),
      toolNameMapping: new Map(),
      approvalRegistry: { register },
      logger: logger(),
      agentHooksMap: new Map([['default', hooks]]),
      memoryAdapters: new Map(),
      feedbackService: { getRatings: () => [] },
      agentStatus: new Map(),
      agentStats: new Map(),
      agentTools: new Map(),
      monitoringEvents: undefined,
      monitoringEmitter: new MonitoringEmitter(
        new EventEmitter(),
        async () => {},
      ),
      modelCatalog: undefined,
      metricsLog: [] as unknown[],
      providerService: {
        listProviderConnections: () => [],
        getLaunchabilityRevision: () => 0,
      },
      getAgentConfigurationRevision: () => 0,
      configLoader: { getLaunchabilityRevision: () => 0 },
      commitAgentConfigurationRead: async (
        _expectedRevision: number,
        operation: () => Promise<unknown>,
      ) => operation(),
    } as any;
    const decisions: unknown[] = [];
    const streamText = vi.fn(
      async (
        _input: unknown,
        options: {
          conversationId?: string;
          delegation?: AgentDelegationContext;
        },
      ) => {
        const invocation: InvocationContext = {
          agentSlug: 'default',
          conversationId: options.conversationId,
          delegation: options.delegation,
        };
        decisions.push(
          await hooks.beforeToolCall!(
            { toolName: 'repo_write', toolCallId: 'call-1', toolArgs: {} },
            invocation,
          ),
        );
        // The decision is what this test is about; end the turn here.
        throw new Error('engine stops after the tool call');
      },
    );
    const app = new Hono();
    app.post('/chat', (c) =>
      streamPrimaryAgentChat({
        c,
        ctx,
        slug: 'station',
        plugin: '',
        input: 'delegated work',
        restOptions: { conversationId: THREAD, delegation },
        injectContext: null,
        ragContext: null,
        agent: {
          getMemory: () => memory,
          model: { modelId: 'test-model' },
          streamText,
        } as any,
        configurationLease: captureRuntimeConfigurationLease(ctx)!,
        orchestrationThreadId: THREAD,
      }),
    );
    const response = await app.request('/chat', { method: 'POST' });
    await response.text();
    expect(streamText).toHaveBeenCalledTimes(1);
    expect(decisions).toHaveLength(1);
    return { decision: decisions[0], register };
  };

  beforeEach(() => {
    const conversations = new Map<string, Record<string, unknown>>();
    memory = {
      getConversation: vi.fn(
        async (id: string) => conversations.get(id) ?? null,
      ),
      createConversation: vi.fn(async (payload: { id: string }) => {
        conversations.set(payload.id, payload);
      }),
      updateConversation: vi.fn(async () => {}),
      addMessage: vi.fn(async () => {}),
      getMessages: vi.fn(async () => []),
      getConversations: vi.fn(async () => []),
    };
  });

  test("a delegate's approval-bound call becomes the relayed thread's pending request and runs once answered", async () => {
    const { decision, register } = await relayedToolCall(childContext());

    expect(register).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0]?.[1]?.metadata).toMatchObject({
      conversationId: THREAD,
      // The Station-agent adapter republishes it as this thread's
      // `request.opened`: the Inbox and the delegate's Session show it.
      orchestrationThreadId: THREAD,
      toolName: 'repo_write',
      source: 'runtime',
    });
    // The operator approved it (the registry settled `true`).
    expect(decision).toBe(true);
  });

  test('a delegate whose delegating Agent sets denyApprovals is still denied without asking', async () => {
    const { decision, register } = await relayedToolCall(
      childContext({ denyApprovals: true }),
    );

    expect(register).not.toHaveBeenCalled();
    expect(decision).toMatchObject({
      allowed: false,
      reason: expect.stringContaining(
        'delegated child sessions cannot grant approvals',
      ),
    });
  });
});
