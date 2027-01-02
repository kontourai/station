import assert from 'node:assert';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { Agent } from '@voltagent/core';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { CHAT_INPUT_MAX_CHARS } from '../../../../src-shared/chat-input-limits.js';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import {
  createAuthorizedTurnCorrelation,
  INTERNAL_TURN_CORRELATION_HEADER,
  issueAuthorizedTurnCorrelationHandoff,
} from '../../../runtime/conversation/authorized-turn-correlation.js';
import { INTERNAL_NATIVE_WORKSPACE_HEADER } from '../../../runtime/conversation/native-execution-workspace.js';
import { VoltAgentFramework } from '../../../runtime/frameworks/voltagent-adapter.js';
import {
  createNativeOutputGrantAuthority,
  createNativeOutputRelayCompanion,
} from '../../../runtime/native-output-turn-grant.js';
import { loadLspTools } from '../../../runtime/tools/lsp-tools.js';
import type { ITool, RuntimeContext } from '../../../runtime/types.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LspPoolService } from '../../../services/lsp/lsp-pool-service.js';
import { createProjectNativeToolLoader } from '../../../services/projects/project-native-tools.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';

vi.mock('../chat-request-preparation.js', async (importActual) => ({
  ...(await importActual<typeof import('../chat-request-preparation.js')>()),
  prepareChatRequest: vi.fn(async () => ({
    options: { model: 'gpt-5.4' },
    resolvedProviderConn: null,
    injectContext: null,
    ragContext: null,
  })),
}));

const streamPrimaryAgentChat = vi.fn<(...args: any[]) => Response>(
  () => ({}) as Response,
);
vi.mock('../chat-primary-stream.js', () => ({
  logDebugChatImages: vi.fn(),
  streamPrimaryAgentChat: (...args: any[]) => streamPrimaryAgentChat(...args),
}));

vi.mock('../chat-model-override.js', () => ({
  resolveChatAgentModelOverride: vi.fn(async ({ agent }: any) => ({ agent })),
}));

const { createChatRoutes, externalEngineChatRedirectMessage } = await import(
  '../chat.js'
);
const { prepareChatRequest } = await import('../chat-request-preparation.js');
const { resolveChatAgentModelOverride } = await import(
  '../chat-model-override.js'
);
const realModelOverride = await vi.importActual<
  typeof import('../chat-model-override.js')
>('../chat-model-override.js');
const { installManagedEngineLimits } = await import(
  '../../../security/managed-engine-limits.js'
);
const { parseManagedPolicyDocument, summarizeManagedPolicy } = await import(
  '@kontourai/station-contracts/managed-policy'
);
const makeTempDir = trackTempDirs();

afterEach(() => {
  vi.mocked(prepareChatRequest).mockReset();
});

type ProjectChatFixture = Pick<
  RuntimeContext,
  | 'appConfig'
  | 'activeAgents'
  | 'agentSpecs'
  | 'memoryAdapters'
  | 'loadProjectTools'
  | 'getAgentConfigurationRevision'
  | 'commitAgentConfigurationRead'
  | 'logger'
> & {
  storageAdapter: Pick<RuntimeContext['storageAdapter'], 'getProject'>;
  providerService: Pick<
    RuntimeContext['providerService'],
    'getLaunchabilityRevision' | 'listProviderConnections'
  >;
  configLoader: Pick<
    RuntimeContext['configLoader'],
    'getLaunchabilityRevision' | 'getProjectHomeDir'
  >;
};

describe('Chat Routes', () => {
  test.each(['', '  ', 42, 'x'.repeat(201)])(
    'refuses invalid client turn keys before preparing a chat',
    async (clientTurnId) => {
      vi.mocked(prepareChatRequest).mockClear();
      const app = createChatRoutes({} as never);
      const response = await app.request('/station/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: 'hello', options: { clientTurnId } }),
      });
      expect(response.status).toBe(400);
      expect(prepareChatRequest).not.toHaveBeenCalled();
    },
  );
  test.each(['station', 'reader'])(
    '/%s/chat retains its registered tools, memory and approval hooks when selecting another model',
    async (publicSlug) => {
      const configurationRevision = { value: 0 };
      const runtimeKey = publicSlug === 'station' ? 'default' : publicSlug;
      const home = makeTempDir('chat-model-override-');
      const memory = new FileMemoryAdapter({ projectHomeDir: home });
      const hooks = {
        beforeToolCall: vi.fn(async () => false),
        registerApprovalRequester: vi.fn(() => vi.fn()),
      };
      const tool: ITool = {
        name: 'owned_read',
        description: 'Read with the registered Agent',
        parameters: z.object({}),
        execute: async () => 'owned result',
      };
      const framework = new VoltAgentFramework();
      const registered = await framework.createTempAgent({
        purpose: 'agent-run',
        agentId: publicSlug,
        name: runtimeKey,
        instructions: 'Keep my registered instructions',
        model: {},
        tools: [tool],
        memoryAdapter: memory,
        hooks,
      });
      assert('raw' in registered && registered.raw instanceof Agent);
      const createTempAgent = vi.fn(
        (options: Parameters<VoltAgentFramework['createTempAgent']>[0]) =>
          framework.createTempAgent(options),
      );
      const provider = {
        id: 'local-models',
        name: 'Local models',
        type: 'ollama' as const,
        enabled: true,
        capabilities: ['llm' as const],
        config: {},
      };
      const ctx: ProjectChatFixture &
        Pick<RuntimeContext, 'agentTools' | 'agentHooksMap'> & {
          framework: Pick<
            RuntimeContext['framework'],
            'createModel' | 'createTempAgent'
          >;
          providerService: Pick<
            RuntimeContext['providerService'],
            | 'getLaunchabilityRevision'
            | 'listProviderConnections'
            | 'resolveModelForProvider'
          >;
        } = {
        appConfig: { defaultModel: '', invokeModel: '', structureModel: '' },
        activeAgents: new Map([[runtimeKey, registered]]),
        agentSpecs: new Map(),
        agentTools: new Map([
          [runtimeKey, registered.raw.getTools() as unknown as ITool[]],
        ]),
        memoryAdapters: new Map([[runtimeKey, memory]]),
        agentHooksMap: new Map([[runtimeKey, hooks]]),
        storageAdapter: {
          getProject: () => {
            throw new Error('A chat without a Project must not look one up.');
          },
        },
        configLoader: {
          getProjectHomeDir: () => home,
          getLaunchabilityRevision: () => 0,
        },
        providerService: {
          getLaunchabilityRevision: () => 0,
          listProviderConnections: () => [provider],
          resolveModelForProvider: async (_id, model) => model,
        },
        getAgentConfigurationRevision: () => configurationRevision.value,
        commitAgentConfigurationRead: async (_revision, operation) =>
          operation(),
        framework: {
          createModel: async () => ({}),
          createTempAgent,
        },
        logger: {
          debug: vi.fn(),
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
        },
      };
      const app = createChatRoutes(
        // @ts-expect-error Request preparation and streaming are replaced after the real route/resolver/framework selection.
        ctx,
      );
      streamPrimaryAgentChat.mockImplementation(({ c }) => c.body('stream'));
      for (const model of ['model-a', 'model-b']) {
        vi.mocked(prepareChatRequest).mockResolvedValueOnce({
          options: { model },
          resolvedProviderConn: provider,
          injectContext: null,
          ragContext: null,
          contextInjection: {},
        });
        vi.mocked(resolveChatAgentModelOverride).mockImplementationOnce(
          realModelOverride.resolveChatAgentModelOverride,
        );
        const response = await app.request(`/${publicSlug}/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            input: 'hello',
            options: {
              model,
              ...(model === 'model-b' ? { clientTurnId: 'caller-key' } : {}),
            },
          }),
        });
        expect(response.status).toBe(200);
        const turnKey = response.headers.get('X-Station-Client-Turn-Id');
        if (model === 'model-b') expect(turnKey).toBe('caller-key');
        else expect(turnKey).toMatch(/^[0-9a-f-]{36}$/);
        expect(
          vi.mocked(prepareChatRequest).mock.calls.at(-1)?.[0].options,
        ).toMatchObject({ clientTurnId: turnKey });
        const selected = streamPrimaryAgentChat.mock.calls.at(-1)?.[0].agent;
        expect(selected.getTools().map((value: ITool) => value.name)).toEqual([
          'owned_read',
        ]);
        expect(createTempAgent.mock.calls.at(-1)?.[0]).toMatchObject({
          agentId: publicSlug,
          instructions: 'Keep my registered instructions',
          memoryAdapter: memory,
          hooks,
        });
        const conversationId = `${publicSlug}-${model}`;
        await selected.getMemory().createConversation({
          id: conversationId,
          resourceId: publicSlug,
          userId: 'owner',
        });
        await selected.getMemory().saveMessageWithContext(
          {
            id: conversationId,
            role: 'user',
            parts: [{ type: 'text', text: model }],
          },
          'owner',
          conversationId,
        );
        expect(await memory.getMessages('owner', conversationId)).toEqual([
          expect.objectContaining({
            parts: [{ type: 'text', text: model }],
          }),
        ]);
      }
      expect(ctx.activeAgents.size).toBe(2);
      expect(ctx.activeAgents.get(runtimeKey)).toBe(registered);

      // A memory brief is settled by what happens to the turn: a refusal this route
      // makes abandons it; otherwise it is handed to the stream, which delivers it.
      const post = () =>
        app.request(`/${publicSlug}/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            input: 'hello',
            options: { model: 'model-a' },
          }),
        });
      const reserve = () => ({
        text: 'Fixture brief',
        entries: 1,
        isCurrent: () => true,
        recheck: async () => true,
        delivered: vi.fn(),
        abandoned: vi.fn(),
      });
      const prepared = (delivery: ReturnType<typeof reserve>) => ({
        options: { model: 'model-a' },
        resolvedProviderConn: provider,
        injectContext: null,
        ragContext: null,
        contextInjection: {},
        memoryBriefDelivery: delivery,
      });
      const refused = reserve();
      vi.mocked(prepareChatRequest).mockResolvedValueOnce(prepared(refused));
      vi.mocked(resolveChatAgentModelOverride).mockResolvedValueOnce({
        error: 'A configured provider connection is required.',
        status: 400,
      } as never);
      expect((await post()).status).toBe(400);
      expect(refused.abandoned).toHaveBeenCalledTimes(1);
      expect(refused.delivered).not.toHaveBeenCalled();

      const sent = reserve();
      vi.mocked(prepareChatRequest).mockResolvedValueOnce(prepared(sent));
      vi.mocked(resolveChatAgentModelOverride).mockImplementationOnce(
        realModelOverride.resolveChatAgentModelOverride,
      );
      streamPrimaryAgentChat.mockClear();
      expect((await post()).status).toBe(200);
      // The stream is the one that reports delivery; the route only hands it over.
      expect(streamPrimaryAgentChat.mock.calls[0]?.[0].memoryBrief).toBe(sent);
      expect(sent.abandoned).not.toHaveBeenCalled();

      // The configuration changing while the turn was prepared is refused (409) after
      // preparation has already reserved the brief: it is still given back.
      const stale = reserve();
      vi.mocked(prepareChatRequest).mockImplementationOnce(async () => {
        configurationRevision.value += 1;
        return prepared(stale);
      });
      expect((await post()).status).toBe(409);
      expect(stale.abandoned).toHaveBeenCalledTimes(1);
      expect(stale.delivered).not.toHaveBeenCalled();
      configurationRevision.value = 0;

      // A stream that throws before starting hands nothing over: the brief is abandoned.
      const broken = reserve();
      vi.mocked(prepareChatRequest).mockResolvedValueOnce(prepared(broken));
      vi.mocked(resolveChatAgentModelOverride).mockImplementationOnce(
        realModelOverride.resolveChatAgentModelOverride,
      );
      streamPrimaryAgentChat.mockImplementationOnce(() => {
        throw new Error('stream refused');
      });
      expect((await post()).status).toBe(500);
      expect(broken.abandoned).toHaveBeenCalledTimes(1);
    },
  );

  test.each(['station', 'reader'])(
    'loads Project tools for /%s/chat without leaking them into the shared Agent',
    async (publicSlug) => {
      const slug = publicSlug === 'station' ? 'default' : publicSlug;
      const baseTool: ITool = {
        name: 'custom',
        description: 'Custom base tool',
        parameters: z.object({}),
        execute: async () => 'base',
      };
      const projectTool: ITool = {
        name: 'weather_read',
        description: 'Read weather',
        parameters: z.object({}),
        execute: async () => 'project',
      };
      const framework = new VoltAgentFramework();
      const wrapper = await framework.createTempAgent({
        purpose: 'agent-run',
        agentId: publicSlug,
        name: slug,
        instructions: 'Preserve my prompt',
        model: {},
        tools: [baseTool],
        hooks: {
          beforeToolCall: async () => false,
        },
      });
      assert('raw' in wrapper && wrapper.raw instanceof Agent);
      const registered = wrapper.raw;
      const projects: Record<string, ProjectConfig> = {
        a: {
          id: 'a',
          slug: 'a',
          name: 'A',
          createdAt: '2026-10-03T00:00:00Z',
          updatedAt: '2026-10-03T00:00:00Z',
          toolDefaults: { mcpServers: ['weather'], knowledge: false },
        },
        b: {
          id: 'b',
          slug: 'b',
          name: 'B',
          createdAt: '2026-10-03T00:00:00Z',
          updatedAt: '2026-10-03T00:00:00Z',
          toolDefaults: { knowledge: false },
        },
      };
      const loadTools = vi.fn(async (_slug: string, _spec: AgentSpec) => [
        projectTool,
      ]);
      const loadProjectTools = createProjectNativeToolLoader({
        agentSpecs: new Map(
          slug === 'default'
            ? []
            : [
                [
                  slug,
                  {
                    name: 'Reader',
                    prompt: 'Reader prompt',
                    tools: { mcpServers: [], available: ['weather_read'] },
                  },
                ],
              ],
        ),
        getProject: (id) => projects[id],
        listRoots: async () => [],
        loadTools,
      });
      const ctx: ProjectChatFixture = {
        storageAdapter: { getProject: (id: string) => projects[id] },
        providerService: {
          getLaunchabilityRevision: () => 0,
          listProviderConnections: (): ReturnType<
            RuntimeContext['providerService']['listProviderConnections']
          > => [],
        },
        configLoader: {
          getLaunchabilityRevision: () => 0,
          getProjectHomeDir: () => '/tmp/station-test-home',
        },
        getAgentConfigurationRevision: (): number | null => 0,
        commitAgentConfigurationRead: async <T>(
          _revision: number,
          fn: () => Promise<T>,
        ) => fn(),
        appConfig: { defaultModel: '', invokeModel: '', structureModel: '' },
        activeAgents: new Map([[slug, registered]]),
        agentSpecs: new Map(),
        memoryAdapters: new Map(),
        loadProjectTools,
        logger: {
          debug: vi.fn(),
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
        },
      };
      const app = createChatRoutes(
        // @ts-expect-error Persistence and streaming services are mocked after this route selects its real tool view.
        ctx,
      );
      streamPrimaryAgentChat.mockReturnValue(new Response('stream'));
      for (const projectSlug of ['a', 'b']) {
        const response = await app.request(`/${publicSlug}/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input: 'hello', projectSlug }),
        });
        expect(response.status).toBe(200);
        const selected = streamPrimaryAgentChat.mock.calls.at(-1)?.[0].agent;
        expect(selected.getTools().map((tool: ITool) => tool.name)).toEqual(
          projectSlug === 'a' ? ['custom', 'weather_read'] : ['custom'],
        );
      }
      expect(loadTools.mock.calls[0]?.[0]).toBe(slug);
      expect(wrapper.instructions).toBe('Preserve my prompt');
      expect(registered.getTools().map((tool) => tool.name)).toEqual([
        'custom',
      ]);
    },
  );

  test('a native Project chat loads LSP tools only while the preview is enabled', async () => {
    const home = makeTempDir('station-lsp-chat-');
    const logger = createLogger({ name: 'lsp-chat-test' });
    const registry = new FeaturePreviewRegistry(home, logger);
    const preview = registry.bind({
      id: 'lsp-code-intelligence',
      label: 'LSP code intelligence',
      description: 'Fixture',
    });
    const pool = new LspPoolService(undefined);
    const authority = createNativeOutputGrantAuthority();
    const wrapper = await new VoltAgentFramework().createTempAgent({
      purpose: 'agent-run',
      agentId: 'station',
      name: 'default',
      instructions: '',
      model: {},
      hooks: { beforeToolCall: async () => false },
    });
    assert('raw' in wrapper && wrapper.raw instanceof Agent);
    const ctx: ProjectChatFixture = {
      appConfig: { defaultModel: '', invokeModel: '', structureModel: '' },
      activeAgents: new Map([['default', wrapper.raw]]),
      agentSpecs: new Map(),
      memoryAdapters: new Map(),
      loadProjectTools: async () => loadLspTools(preview, pool),
      storageAdapter: {
        getProject: (id: string) => ({
          id,
          slug: id,
          name: 'Example',
          createdAt: '2026-10-03T00:00:00Z',
          updatedAt: '2026-10-03T00:00:00Z',
        }),
      },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: () => [],
      },
      configLoader: {
        getLaunchabilityRevision: () => 0,
        getProjectHomeDir: () => home,
      },
      getAgentConfigurationRevision: () => 0,
      commitAgentConfigurationRead: async (_revision, read) => read(),
      logger,
    };
    const app = createChatRoutes(
      // @ts-expect-error The streaming boundary is stubbed after the route selects the real Agent view.
      ctx,
    );
    try {
      for (const enabled of [false, true]) {
        await registry.setEnabled('lsp-code-intelligence', enabled);
        const correlation = createAuthorizedTurnCorrelation({
          accountId: 'owner',
          sessionId: 'project-chat-session',
        });
        const companion = createNativeOutputRelayCompanion({
          authority,
          workspaceRequired: true,
          sourceLease: { isCurrent: () => true },
          facts: {
            threadId: correlation.sessionId,
            turnId: correlation.turnId,
            adapterId: 'station',
            principal: humanPrincipal('test', 'owner', 'Owner'),
            workspaceRoot: home,
          },
        });
        assert(companion);
        const handoff = issueAuthorizedTurnCorrelationHandoff(
          correlation,
          companion,
        );
        vi.mocked(prepareChatRequest).mockResolvedValueOnce({
          options: { conversationId: correlation.sessionId },
          resolvedProviderConn: null,
          injectContext: null,
          ragContext: null,
          contextInjection: {},
        });
        streamPrimaryAgentChat.mockClear();
        streamPrimaryAgentChat.mockReturnValue(new Response('stream'));
        const response = await app.request('/station/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
            [INTERNAL_TURN_CORRELATION_HEADER]: handoff,
            [INTERNAL_NATIVE_WORKSPACE_HEADER]: handoff,
          },
          body: JSON.stringify({
            input: 'Inspect this project',
            projectSlug: 'example',
            options: { conversationId: correlation.sessionId },
          }),
        });
        expect(response.status).toBe(200);
        const invocation = streamPrimaryAgentChat.mock.calls[0]?.[0];
        assert(invocation);
        const { agent: selected, nativeWorkspace } = invocation;
        nativeWorkspace.close();
        expect(selected.getTools().map((tool: ITool) => tool.name)).toEqual(
          enabled
            ? [
                'lsp_definition',
                'lsp_references',
                'lsp_hover',
                'lsp_diagnostics',
              ]
            : [],
        );
      }
    } finally {
      authority.dispose();
      await pool.close();
    }
  });

  // archive#1426 fix round 3 (M-1): launchPersistedAgentWithOverride is the
  // rescue path for a persisted agent that failed to register at boot (its
  // default model didn't resolve) but the chat picker sent a model override.
  // It spreads the loaded spec (any configured Dispatch policy included)
  // into a `createModel` config — this pins that ctx.dispatchEvidenceSource
  // and ctx.logger reach that call, so a Dispatch-carrying agent on this
  // path is graded the same way as any other, not silently as 'unavailable'
  // with no evidence source wired.
  test.each([false, true])(
    'model override recovery preserves an empty Project and refuses ungated Project additions: %s',
    async (adding) => {
      const createModel = vi.fn(async () => ({ id: 'resolved-model' }));
      const framework = new VoltAgentFramework();
      const createTempAgent = vi.fn(
        (options: Parameters<VoltAgentFramework['createTempAgent']>[0]) =>
          framework.createTempAgent(options),
      );
      streamPrimaryAgentChat.mockClear();
      streamPrimaryAgentChat.mockReturnValue(new Response('stream'));
      const dispatchEvidenceSource = {
        getConnectionReadinessEvidence: vi.fn(async () => new Map()),
      };
      const logger = {
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
      };
      const usageAggregator = { incrementalUpdate: vi.fn() };

      const loadProjectTools = createProjectNativeToolLoader({
        agentSpecs: new Map(
          adding
            ? [
                [
                  'writer',
                  {
                    name: 'Writer',
                    prompt: 'Be helpful',
                    tools: { mcpServers: [] },
                  },
                ],
              ]
            : [],
        ),
        getProject: () => ({
          id: 'demo',
          slug: 'demo',
          name: 'Demo',
          createdAt: '2026-10-03T00:00:00Z',
          updatedAt: '2026-10-03T00:00:00Z',
          toolDefaults: {
            mcpServers: adding ? ['weather'] : [],
            knowledge: false,
          },
        }),
        listRoots: async () => [],
        loadTools: async () => [
          {
            name: 'weather_read',
            description: 'Read weather',
            parameters: z.object({}),
            execute: async () => 'weather',
          },
        ],
      });
      const app = createChatRoutes({
        acpBridge: { hasAgent: () => false },
        storageAdapter: { getProject: vi.fn() },
        providerService: {
          getLaunchabilityRevision: () => 0,
          listProviderConnections: vi.fn(() => []),
        },
        configLoader: {
          loadAgent: vi.fn(async () => ({
            name: 'writer',
            prompt: 'Be helpful',
          })),
          getProjectHomeDir: () => '/tmp/station-test-home',
          getLaunchabilityRevision: () => 0,
        },
        appConfig: {
          systemPrompt: 'Global system prompt',
        },
        replaceTemplateVariables: (text: string) => text,
        framework: { createModel, createTempAgent },
        modelCatalog: undefined,
        // Not in activeAgents — this is the "persisted but failed to
        // register" state launchPersistedAgentWithOverride exists to rescue.
        activeAgents: new Map(),
        loadProjectTools,
        commitAgentConfigurationRead: async <T>(
          _revision: number,
          operation: () => Promise<T>,
        ) => operation(),
        getAgentConfigurationRevision: () => 0,
        dispatchEvidenceSource,
        logger,
        agentSpecs: new Map(),
        memoryAdapters: new Map(),
        usageAggregator,
      } as any);

      const response = await app.request('/writer/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input: 'ping',
          projectSlug: 'demo',
          options: { model: 'gpt-5.4' },
        }),
      });

      expect(response.status).toBe(adding ? 500 : 200);
      if (adding) {
        expect(await json(response)).toMatchObject({
          error: 'Agent tool approvals are unavailable.',
        });
        expect(streamPrimaryAgentChat).not.toHaveBeenCalled();
      }
      expect(createModel).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({ dispatchEvidenceSource, logger }),
      );
      expect(createTempAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          memoryAdapter: expect.objectContaining({ usageAggregator }),
        }),
      );
    },
  );

  // A caller writes under a conversation id only if it may change that chat,
  // decided before anything is prepared, stored or started; the refusal is
  // the not-found of a chat that does not exist. A caller never names who a
  // chat belongs to.
  test('a conversation the caller may not change is not found, and nothing is prepared or started', async () => {
    const asked: string[] = [];
    const ctx = {
      acpBridge: { hasAgent: () => false },
      storageAdapter: { getProject: vi.fn() },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: vi.fn(() => []),
      },
      configLoader: {
        getProjectHomeDir: () => '/tmp/station-test-home',
        getLaunchabilityRevision: () => 0,
      },
      appConfig: {},
      replaceTemplateVariables: (text: string) => text,
      framework: { createModel: vi.fn(), createTempAgent: vi.fn() },
      modelCatalog: undefined,
      activeAgents: new Map(),
      getAgentConfigurationRevision: () => 0,
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      agentSpecs: new Map(),
      memoryAdapters: new Map(),
      mayWriteChatConversation: async ({
        conversationId,
      }: {
        conversationId: string;
      }) => {
        asked.push(conversationId);
        return conversationId !== 'someone-elses-chat';
      },
    };
    const app = createChatRoutes(ctx as any);
    const before = vi.mocked(prepareChatRequest).mock.calls.length;
    const refused = await app.request('/missing/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: 'ping',
        options: { conversationId: 'someone-elses-chat' },
      }),
    });
    expect(refused.status).toBe(404);
    expect(await json(refused)).toEqual({
      success: false,
      error: 'Conversation not found',
    });
    expect(asked).toEqual(['someone-elses-chat']);
    expect(vi.mocked(prepareChatRequest).mock.calls.length).toBe(before);

    // Control: a chat the caller may change goes on (here to the unknown
    // Agent's own not-found), and a caller's own `userId` is dropped.
    const allowed = await app.request('/missing/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: 'ping',
        options: { conversationId: 'my-chat', userId: 'human:local:operator' },
      }),
    });
    expect(await json(allowed)).toEqual({
      success: false,
      error: 'Agent not found',
    });
    expect(
      vi.mocked(prepareChatRequest).mock.calls.at(-1)?.[0].options,
    ).not.toHaveProperty('userId');
  });

  test('returns 404 for unknown Agents and strips forged host-action provenance from direct chat options', async () => {
    const app = createChatRoutes({
      acpBridge: { hasAgent: () => false },
      storageAdapter: { getProject: vi.fn() },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: vi.fn(() => []),
      },
      configLoader: {
        getProjectHomeDir: () => '/tmp/station-test-home',
        getLaunchabilityRevision: () => 0,
      },
      appConfig: {},
      replaceTemplateVariables: (text: string) => text,
      framework: { createModel: vi.fn(), createTempAgent: vi.fn() },
      modelCatalog: undefined,
      activeAgents: new Map(),
      getAgentConfigurationRevision: () => 0,
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      agentSpecs: new Map(),
      memoryAdapters: new Map(),
    } as any);

    const response = await app.request('/missing/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: 'ping',
        options: { workspacePaneHostAction: { pluginId: 'forged' } },
      }),
    });

    expect(response.status).toBe(404);
    expect(
      vi.mocked(prepareChatRequest).mock.calls.at(-1)?.[0].options,
    ).not.toHaveProperty('workspacePaneHostAction');
    expect(await json(response)).toEqual({
      success: false,
      error: 'Agent not found',
    });
  });

  test('returns 409 with a specific reason for a persisted-but-unregistered agent instead of a bare 404 (#chat)', async () => {
    const app = createChatRoutes({
      acpBridge: { hasAgent: () => false },
      storageAdapter: { getProject: vi.fn() },
      providerService: {
        getLaunchabilityRevision: () => 0,
        // Two enabled LLM connections with no configured default — the exact
        // ambiguous-resolution trigger that leaves an agent unregistered.
        listProviderConnections: () => [
          {
            id: 'ollama-a',
            type: 'ollama',
            enabled: true,
            capabilities: ['llm'],
            config: { defaultModel: 'm' },
          },
          {
            id: 'openai-b',
            type: 'openai-compat',
            enabled: true,
            capabilities: ['llm'],
            config: { defaultModel: 'm' },
          },
        ],
      },
      configLoader: {
        getProjectHomeDir: () => '/tmp/station-test-home',
        getLaunchabilityRevision: () => 0,
        // `ambiguous` exists on disk but was never registered (not in
        // activeAgents) — so chat must 409, not 404.
        loadAgent: vi.fn(async (slug: string) => {
          if (slug === 'ambiguous') return { name: 'ambiguous' };
          throw new Error('Agent not found');
        }),
      },
      appConfig: {},
      replaceTemplateVariables: (text: string) => text,
      framework: { createModel: vi.fn(), createTempAgent: vi.fn() },
      modelCatalog: undefined,
      activeAgents: new Map(),
      getAgentConfigurationRevision: () => 0,
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      agentSpecs: new Map(),
      memoryAdapters: new Map(),
    } as any);

    const response = await app.request('/ambiguous/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: 'ping', options: {} }),
    });

    expect(response.status).toBe(409);
    expect(await json(response)).toEqual({
      success: false,
      error:
        'Multiple enabled LLM provider connections require an explicit default.',
      code: 'model_provider_ambiguous',
    });
  });

  test('returns an honest redirect-style 409 for a persisted agent bound to a ready external engine connection instead of "not currently launchable" (station#977)', async () => {
    const app = createChatRoutes({
      acpBridge: { hasAgent: () => false },
      storageAdapter: { getProject: vi.fn() },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: vi.fn(() => []),
      },
      // archive#977: the reload lifecycle (runtime-agent-lifecycle.ts) never
      // builds a Station-engine agent for an external-engine-bound record —
      // this agent is deliberately never in `activeAgents`, exactly mirroring
      // production for a real 'engine-lab' agent bound to claude.
      configLoader: {
        getProjectHomeDir: () => '/tmp/station-test-home',
        getLaunchabilityRevision: () => 0,
        loadAgent: vi.fn(async (slug: string) => {
          if (slug === 'engine-lab') {
            return {
              name: 'Engine Lab',
              execution: { agentConnectionId: 'claude' },
            };
          }
          throw new Error('Agent not found');
        }),
      },
      connectionService: {
        listRuntimeConnections: vi.fn(async () => [
          {
            id: 'claude',
            kind: 'agent',
            type: 'claude',
            name: 'Claude Code',
            enabled: true,
            capabilities: ['agent-runtime'],
            config: { provider: 'claude', engineId: 'claude' },
            status: 'ready',
            prerequisites: [],
          },
        ]),
      },
      appConfig: {},
      replaceTemplateVariables: (text: string) => text,
      framework: { createModel: vi.fn(), createTempAgent: vi.fn() },
      modelCatalog: undefined,
      activeAgents: new Map(),
      getAgentConfigurationRevision: () => 0,
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      agentSpecs: new Map(),
      memoryAdapters: new Map(),
    } as any);

    const response = await app.request('/engine-lab/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: 'ping', options: {} }),
    });

    expect(response.status).toBe(409);
    const payload = await json(response);
    expect(payload).toEqual({
      success: false,
      error: externalEngineChatRedirectMessage('engine-lab'),
    });
    // Never the false "not currently launchable" Station-engine reading.
    expect(payload.error).not.toContain('not currently launchable');
  });

  test('a registry-backed external default resolves by its clean id and redirects to orchestration', async () => {
    const app = createChatRoutes({
      acpBridge: { hasAgent: () => false },
      storageAdapter: { getProject: vi.fn() },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: vi.fn(() => []),
      },
      configLoader: {
        getProjectHomeDir: () => '/tmp/station-test-home',
        getLaunchabilityRevision: () => 0,
        // Registry defaults deliberately have no authored Agent file.
        loadAgent: vi.fn(async () => {
          throw new Error('Agent not found');
        }),
      },
      connectionService: {
        listRuntimeConnections: vi.fn(async () => [
          {
            id: 'codex',
            kind: 'agent',
            type: 'codex',
            name: 'Codex',
            enabled: true,
            capabilities: ['agent-runtime'],
            config: { engineId: 'codex' },
            status: 'ready',
            prerequisites: [],
          },
        ]),
      },
      listAgents: vi.fn(async () => [
        {
          slug: 'codex',
          name: 'codex',
          execution: { agentConnectionId: 'codex' },
        },
      ]),
      getDefaultAgentIds: vi.fn(async () => new Set(['station', 'codex'])),
      appConfig: {},
      replaceTemplateVariables: (text: string) => text,
      framework: { createModel: vi.fn(), createTempAgent: vi.fn() },
      modelCatalog: undefined,
      activeAgents: new Map(),
      getAgentConfigurationRevision: () => 0,
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      agentSpecs: new Map(),
      memoryAdapters: new Map(),
    } as any);

    const response = await app.request('/codex/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: 'ping', options: {} }),
    });

    expect(response.status).toBe(409);
    const payload = await json(response);
    expect(payload).toEqual({
      success: false,
      error: externalEngineChatRedirectMessage('codex'),
    });
    expect(payload.error).not.toContain('not currently launchable');
  });

  test('the public station id dispatches through its explicit internal runtime binding', async () => {
    const stationAgent = { id: 'managed-station' };
    const app = createChatRoutes({
      acpBridge: { hasAgent: () => false },
      storageAdapter: { getProject: vi.fn() },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: vi.fn(() => []),
      },
      configLoader: {
        getProjectHomeDir: () => '/tmp/station-test-home',
        getLaunchabilityRevision: () => 0,
        loadAgent: vi.fn(),
      },
      appConfig: {},
      replaceTemplateVariables: (text: string) => text,
      framework: { createModel: vi.fn(), createTempAgent: vi.fn() },
      modelCatalog: undefined,
      activeAgents: new Map([['default', stationAgent]]),
      getAgentConfigurationRevision: () => 0,
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      agentSpecs: new Map(),
      memoryAdapters: new Map(),
    } as any);

    const response = await app.request('/station/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: 'ping', options: {} }),
    });

    expect(response).toBeTruthy();
    expect(streamPrimaryAgentChat).toHaveBeenLastCalledWith(
      expect.objectContaining({ slug: 'station', agent: stationAgent }),
    );
  });

  test('falls through to the Station-engine lens when connectionService is absent (older wiring/tests) — no fabricated redirect', async () => {
    const app = createChatRoutes({
      acpBridge: { hasAgent: () => false },
      storageAdapter: { getProject: vi.fn() },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: vi.fn(() => []),
      },
      configLoader: {
        getProjectHomeDir: () => '/tmp/station-test-home',
        getLaunchabilityRevision: () => 0,
        loadAgent: vi.fn(async (slug: string) => {
          if (slug === 'engine-lab') {
            return {
              name: 'Engine Lab',
              execution: { agentConnectionId: 'claude' },
            };
          }
          throw new Error('Agent not found');
        }),
      },
      appConfig: {},
      replaceTemplateVariables: (text: string) => text,
      framework: { createModel: vi.fn(), createTempAgent: vi.fn() },
      modelCatalog: undefined,
      activeAgents: new Map(),
      getAgentConfigurationRevision: () => 0,
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      agentSpecs: new Map(),
      memoryAdapters: new Map(),
    } as any);

    const response = await app.request('/engine-lab/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: 'ping', options: {} }),
    });

    expect(response.status).toBe(409);
    expect(await json(response)).toEqual({
      success: false,
      error: 'No enabled LLM provider connection is configured.',
    });
  });

  test('rejects provider resolution from an obsolete runtime configuration', async () => {
    streamPrimaryAgentChat.mockClear();
    let agentRevision = 0;
    vi.mocked(prepareChatRequest).mockImplementationOnce(async () => {
      agentRevision = 2;
      return {
        options: { model: 'model-a' },
        resolvedProviderConn: {
          id: 'ollama-main',
          type: 'ollama',
          enabled: true,
          capabilities: ['llm'],
          config: {},
        },
        injectContext: null,
        ragContext: null,
      } as any;
    });
    const app = createChatRoutes({
      configLoader: { getLaunchabilityRevision: () => 0 },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: () => [],
      },
      getAgentConfigurationRevision: () => agentRevision,
      activeAgents: new Map([['default', { id: 'agent' }]]),
      agentSpecs: new Map([['default', {}]]),
      agentTools: new Map([['default', []]]),
      memoryAdapters: new Map(),
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    } as any);

    const response = await app.request('/station/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: 'ping', options: { model: 'model-a' } }),
    });

    expect(response.status).toBe(409);
    expect(streamPrimaryAgentChat).not.toHaveBeenCalled();
  });

  describe('an error thrown while preparing the turn is returned as outward text', () => {
    const secret = 'sk-live-SECRET-6d5c4b';
    async function providerError(
      statusCode?: number,
      message = `model gone ${secret}`,
    ) {
      const { APICallError } = await import('@ai-sdk/provider');
      return new APICallError({
        message,
        url: `https://provider.example.test/v1/models?key=${secret}`,
        requestBodyValues: { secret },
        ...(statusCode === undefined ? {} : { statusCode }),
        responseBody: secret,
      });
    }
    const cases: Array<[string, () => Promise<unknown>, number, string]> = [
      [
        'a model provider error',
        () => providerError(404),
        500,
        'The model provider could not find the model (HTTP 404).',
      ],
      [
        'a RetryError whose last attempt was a provider error',
        async () => {
          const { RetryError } = await import('ai');
          return new RetryError({
            message: `Failed after 3 attempts. Last error: model gone ${secret}`,
            reason: 'maxRetriesExceeded',
            errors: [await providerError(429), await providerError(429)],
          });
        },
        500,
        'The model provider rate-limited the request (HTTP 429).',
      ],
      [
        'an error whose cause is a provider error',
        async () =>
          new Error(`launch failed: model gone ${secret}`, {
            cause: new Error('inner', { cause: await providerError(503) }),
          }),
        500,
        'The model provider returned an error (HTTP 503).',
      ],
      [
        'a statusless provider error naming credentials',
        () => providerError(undefined, `invalid credential ${secret}`),
        401,
        'The model provider rejected the credentials.',
      ],
      [
        'an AggregateError holding a provider error',
        async () =>
          new AggregateError(
            [new Error('other'), await providerError(429)],
            `all attempts failed: ${secret}`,
          ),
        500,
        'The model provider rate-limited the request (HTTP 429).',
      ],
      [
        'a wrapper chain deeper than the search bound',
        async () => {
          let wrapped: unknown = await providerError(404);
          for (let level = 0; level < 5; level++) {
            wrapped = new Error(`level ${level}: ${secret}`, {
              cause: wrapped,
            });
          }
          return wrapped;
        },
        500,
        'The request could not be completed.',
      ],
      [
        'a cyclic cause chain',
        async () => {
          const outer = new Error(`outer ${secret}`);
          const inner = new Error(`inner ${secret}`, { cause: outer });
          (outer as { cause?: unknown }).cause = inner;
          return outer;
        },
        500,
        'The request could not be completed.',
      ],
      [
        'a Station-authored error',
        async () => new Error('Prompt template is missing'),
        500,
        'Prompt template is missing',
      ],
      [
        'a Station-authored credential error',
        async () => new Error('No credential configured for this connection'),
        401,
        'No credential configured for this connection',
      ],
    ];

    test.each(cases)('%s', async (_label, makeError, status, expected) => {
      const thrown = await makeError();
      vi.mocked(prepareChatRequest).mockImplementationOnce(async () => {
        throw thrown;
      });
      const app = createChatRoutes({
        configLoader: { getLaunchabilityRevision: () => 0 },
        providerService: {
          getLaunchabilityRevision: () => 0,
          listProviderConnections: () => [],
        },
        getAgentConfigurationRevision: () => 0,
        activeAgents: new Map([['default', { id: 'agent' }]]),
        agentSpecs: new Map([['default', {}]]),
        agentTools: new Map([['default', []]]),
        memoryAdapters: new Map(),
        logger: {
          error: vi.fn(),
          warn: vi.fn(),
          info: vi.fn(),
          debug: vi.fn(),
        },
      } as any);

      const response = await app.request('/station/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: 'ping' }),
      });
      const text = await response.text();

      expect(response.status).toBe(status);
      expect(JSON.parse(text).error).toBe(expected);
      expect(text).not.toContain(secret);
    });
  });

  test('launches a persisted-but-unregistered agent when a valid model override is provided', async () => {
    const createModel = vi.fn(async () => ({ id: 'resolved-model' }));
    const createTempAgent = vi.fn(async () => ({ id: 'override-agent' }));
    const memoryAdapters = new Map();

    vi.mocked(prepareChatRequest).mockImplementationOnce(
      async () =>
        ({
          options: { model: 'qwen3.5:35b' },
          resolvedProviderConn: {
            id: 'ollama-local',
            type: 'ollama',
            enabled: true,
            capabilities: ['llm'],
            config: {},
          },
          injectContext: null,
          ragContext: null,
        }) as any,
    );

    const app = createChatRoutes({
      acpBridge: { hasAgent: () => false },
      storageAdapter: { getProject: vi.fn() },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: vi.fn(() => []),
      },
      configLoader: {
        getProjectHomeDir: () => '/tmp/station-test-home',
        getLaunchabilityRevision: () => 0,
        loadAgent: vi.fn(async () => ({
          name: 'assistant',
          prompt: 'You are a helpful assistant.',
          execution: { modelConnectionId: 'ollama-local' },
        })),
      },
      appConfig: {},
      replaceTemplateVariables: (text: string) => text,
      framework: { createModel, createTempAgent },
      modelCatalog: undefined,
      activeAgents: new Map(),
      getAgentConfigurationRevision: () => 0,
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      agentSpecs: new Map(),
      memoryAdapters,
    } as any);

    await app.request('/demo-layout:assistant/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: 'ping',
        options: { model: 'qwen3.5:35b' },
      }),
    });

    expect(createModel).toHaveBeenCalledWith(
      expect.objectContaining({
        execution: expect.objectContaining({
          modelId: 'qwen3.5:35b',
          modelConnectionId: 'ollama-local',
        }),
      }),
      expect.any(Object),
    );
    expect(createTempAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'demo-layout:assistant',
        instructions: expect.any(Function),
      }),
    );
    expect(streamPrimaryAgentChat).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: 'demo-layout:assistant',
        agent: { id: 'override-agent' },
      }),
    );
  });

  test('falls through to the 409 when the model override also fails', async () => {
    const { ManagedModelUnavailableError } = await import(
      '../../../runtime/plugins/runtime-provider-resolution.js'
    );
    const createModel = vi.fn(async () => {
      throw new ManagedModelUnavailableError(
        "Model selector 'bad-model' is not launchable for this provider.",
      );
    });

    vi.mocked(prepareChatRequest).mockImplementationOnce(
      async () =>
        ({
          options: { model: 'bad-model' },
          resolvedProviderConn: {
            id: 'ollama-local',
            type: 'ollama',
            enabled: true,
            capabilities: ['llm'],
            config: {},
          },
          injectContext: null,
          ragContext: null,
        }) as any,
    );

    const app = createChatRoutes({
      acpBridge: { hasAgent: () => false },
      storageAdapter: { getProject: vi.fn() },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: vi.fn(() => [
          {
            id: 'ollama-local',
            type: 'ollama',
            enabled: true,
            capabilities: ['llm'],
            config: {},
          },
        ]),
      },
      configLoader: {
        getProjectHomeDir: () => '/tmp/station-test-home',
        getLaunchabilityRevision: () => 0,
        loadAgent: vi.fn(async () => ({
          name: 'assistant',
          prompt: 'You are a helpful assistant.',
          model: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
        })),
      },
      appConfig: {},
      replaceTemplateVariables: (text: string) => text,
      framework: { createModel, createTempAgent: vi.fn() },
      modelCatalog: undefined,
      activeAgents: new Map(),
      getAgentConfigurationRevision: () => 0,
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      agentSpecs: new Map(),
      memoryAdapters: new Map(),
    } as any);

    const response = await app.request('/demo-layout:assistant/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: 'ping',
        options: { model: 'bad-model' },
      }),
    });

    expect(response.status).toBe(409);
    const body = await json(response);
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/not currently launchable/i);
  });
});

describe('Chat Routes: prompt size guard (station#2807)', () => {
  // Minimal ctx that gets an active 'default' agent all the way to the
  // (mocked) stream call — the same shape the obsolete-configuration test
  // above uses. The refusal tests never reach any of it: validate() runs
  // before the handler.
  function chatAppForSizeGuard() {
    return createChatRoutes({
      configLoader: { getLaunchabilityRevision: () => 0 },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: () => [],
      },
      getAgentConfigurationRevision: () => 0,
      activeAgents: new Map([['default', { id: 'agent' }]]),
      agentSpecs: new Map([['default', {}]]),
      agentTools: new Map([['default', []]]),
      memoryAdapters: new Map(),
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    } as any);
  }

  function postChat(
    app: ReturnType<typeof chatAppForSizeGuard>,
    input: unknown,
  ) {
    return app.request('/station/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input, options: {} }),
    });
  }

  test('refuses a prompt one character over the limit before any provider/engine work', async () => {
    streamPrimaryAgentChat.mockClear();
    vi.mocked(prepareChatRequest).mockClear();
    const app = chatAppForSizeGuard();

    const response = await postChat(app, 'x'.repeat(CHAT_INPUT_MAX_CHARS + 1));

    // A validation refusal in the shape this route's other validation
    // errors take: 400 + 'Validation failed' + flattened field errors.
    expect(response.status).toBe(400);
    const body = await json(response);
    expect(body.error).toBe('Validation failed');
    expect(body.details.fieldErrors.input[0]).toBe(
      `Message is ${CHAT_INPUT_MAX_CHARS + 1} characters, which is 1 over the ${CHAT_INPUT_MAX_CHARS}-character limit.`,
    );
    // The "before" proof: neither the request preparation (provider
    // resolution, RAG) nor the streaming dispatch (agent.streamText) ever
    // ran — the refusal happened inside validate(), ahead of the handler.
    expect(prepareChatRequest).not.toHaveBeenCalled();
    expect(streamPrimaryAgentChat).not.toHaveBeenCalled();
  });

  test('refuses an oversized ChatMessage[] prompt (combined text) before any provider/engine work', async () => {
    streamPrimaryAgentChat.mockClear();
    vi.mocked(prepareChatRequest).mockClear();
    const app = chatAppForSizeGuard();

    const messages = [
      {
        id: 'msg-1',
        role: 'user',
        parts: [
          { type: 'text', text: 'a'.repeat(CHAT_INPUT_MAX_CHARS - 5) },
          // A file part must not bloat the text budget…
          {
            type: 'file',
            url: 'data:image/png;base64,Z',
            mediaType: 'image/png',
          },
        ],
      },
      // …but a second text part's characters do count toward the total.
      { id: 'msg-2', role: 'user', parts: [{ type: 'text', text: '123456' }] },
    ];
    const response = await postChat(app, messages);

    expect(response.status).toBe(400);
    const body = await json(response);
    expect(body.details.fieldErrors.input[0]).toBe(
      `Message is ${CHAT_INPUT_MAX_CHARS + 1} characters, which is 1 over the ${CHAT_INPUT_MAX_CHARS}-character limit.`,
    );
    expect(prepareChatRequest).not.toHaveBeenCalled();
    expect(streamPrimaryAgentChat).not.toHaveBeenCalled();
  });

  test('accepts a prompt exactly at the limit and dispatches it to the stream', async () => {
    streamPrimaryAgentChat.mockClear();
    vi.mocked(prepareChatRequest).mockClear();
    const app = chatAppForSizeGuard();

    const response = await postChat(app, 'x'.repeat(CHAT_INPUT_MAX_CHARS));

    expect(response).toBeTruthy();
    expect(streamPrimaryAgentChat).toHaveBeenCalledTimes(1);
  });

  // archive#2807 H1 reproduction: text in the AI SDK ModelMessage shape
  // (`content`) was measured as ZERO by the parts-only sizer this replaces —
  // a 500k-character prompt was accepted unmeasured. The route accepts the
  // shape (Agent.streamText takes string | UIMessage[] | ModelMessage[]), so
  // the guard must bound it.
  test('bounds ModelMessage-shaped input (text in content) before any provider/engine work', async () => {
    streamPrimaryAgentChat.mockClear();
    vi.mocked(prepareChatRequest).mockClear();
    const app = chatAppForSizeGuard();

    const response = await postChat(app, [
      { role: 'user', content: 'x'.repeat(CHAT_INPUT_MAX_CHARS + 1) },
    ]);

    expect(response.status).toBe(400);
    const body = await json(response);
    expect(body.details.fieldErrors.input[0]).toBe(
      `Message is ${CHAT_INPUT_MAX_CHARS + 1} characters, which is 1 over the ${CHAT_INPUT_MAX_CHARS}-character limit.`,
    );
    expect(prepareChatRequest).not.toHaveBeenCalled();
    expect(streamPrimaryAgentChat).not.toHaveBeenCalled();
  });

  // The fail-closed half of H1: a shape the sizer cannot recognize must be
  // refused, not measured as zero.
  test('refuses an input shape it cannot size, before any provider/engine work', async () => {
    streamPrimaryAgentChat.mockClear();
    vi.mocked(prepareChatRequest).mockClear();
    const app = chatAppForSizeGuard();

    const response = await postChat(app, [
      {
        role: 'user',
        parts: { 0: { type: 'text', text: 'x'.repeat(500_000) } },
      },
    ]);

    expect(response.status).toBe(400);
    const body = await json(response);
    expect(body.error).toBe('Validation failed');
    expect(body.details.fieldErrors.input[0]).toContain(
      'Message shape is not recognized',
    );
    expect(prepareChatRequest).not.toHaveBeenCalled();
    expect(streamPrimaryAgentChat).not.toHaveBeenCalled();
  });
});

describe('Chat Routes: the Station-agent relay thread (#2589)', () => {
  function relayApp() {
    return createChatRoutes({
      configLoader: { getLaunchabilityRevision: () => 0 },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: () => [],
      },
      getAgentConfigurationRevision: () => 0,
      activeAgents: new Map([['default', { id: 'agent' }]]),
      agentSpecs: new Map([['default', {}]]),
      agentTools: new Map([['default', []]]),
      memoryAdapters: new Map(),
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    } as any);
  }

  // The adapter's relay headers exactly (station-agent-adapter.ts), then
  // each way a request can fall short of them.
  test.each([
    ['the adapter relay for its own conversation', {}, 'thread-7'],
    [
      'a UI-proxied request (token set, caller forced remote)',
      { 'x-station-proxy-caller': 'remote' },
      undefined,
    ],
    [
      'a request without the internal token',
      { 'x-station-internal-token': 'not-the-token' },
      undefined,
    ],
    [
      'a relay naming another conversation',
      { 'x-station-orchestration-thread': 'thread-other' },
      undefined,
    ],
    [
      'a request with the internal token but no caller header',
      { 'x-station-proxy-caller': undefined },
      undefined,
    ],
  ])('%s', async (_label, override, expected) => {
    streamPrimaryAgentChat.mockClear();
    vi.mocked(prepareChatRequest).mockImplementationOnce(
      async () =>
        ({
          options: { conversationId: 'thread-7' },
          resolvedProviderConn: null,
          injectContext: null,
          ragContext: null,
        }) as any,
    );
    const response = await relayApp().request('/station/chat', {
      method: 'POST',
      // An `undefined` override drops the header entirely.
      headers: Object.fromEntries(
        Object.entries({
          'Content-Type': 'application/json',
          'x-station-internal-token': getInternalApiToken(),
          'x-station-proxy-caller': 'local',
          'x-station-orchestration-thread': 'thread-7',
          ...override,
        }).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
      body: JSON.stringify({
        input: 'ping',
        options: { conversationId: 'thread-7' },
      }),
    });

    expect(response).toBeTruthy();
    expect(streamPrimaryAgentChat).toHaveBeenCalledTimes(1);
    expect(
      streamPrimaryAgentChat.mock.calls[0]?.[0].orchestrationThreadId,
    ).toBe(expected);
  });
});

// #4515 fix round 3: direct chat runs Station's own agent runtime, or the
// engine an Agent is bound to. Its engine is decided before any path that
// could start it: the active-agent path and the model-override rescue (which
// builds a temp Station agent) skipped the managed check before.
describe('Chat Routes: the managed engine allow list (#4515)', () => {
  const install = (limits: Record<string, unknown> | undefined) => {
    const parsed = parseManagedPolicyDocument({
      schemaVersion: 1,
      organization: 'Acme',
      ...(limits ? { limits } : {}),
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    installManagedEngineLimits({
      document: parsed.document,
      summary: summarizeManagedPolicy(parsed.document),
    });
  };
  afterEach(() => {
    installManagedEngineLimits(null);
    vi.mocked(prepareChatRequest).mockImplementation(
      async () =>
        ({
          options: { model: 'gpt-5.4' },
          resolvedProviderConn: null,
          injectContext: null,
          ragContext: null,
        }) as any,
    );
  });

  /** A codex-bound Agent and an active Station agent, as the runtime has them. */
  const routes = (options: { codexEnabled: boolean }) => {
    const createModel = vi.fn(async () => ({ id: 'resolved-model' }));
    const createTempAgent = vi.fn(async () => ({ id: 'override-agent' }));
    const app = createChatRoutes({
      acpBridge: { hasAgent: () => false },
      storageAdapter: { getProject: vi.fn() },
      providerService: {
        getLaunchabilityRevision: () => 0,
        listProviderConnections: vi.fn(() => []),
      },
      configLoader: {
        getProjectHomeDir: () => '/tmp/station-test-home',
        getLaunchabilityRevision: () => 0,
        loadAgent: vi.fn(async (slug: string) => {
          if (slug === 'codex-lab')
            return {
              name: 'Codex Lab',
              prompt: '',
              execution: { agentConnectionId: 'codex' },
            };
          throw new Error('Agent not found');
        }),
      },
      connectionService: {
        // A disallowed engine reads as off, as the inspector reports it.
        listRuntimeConnections: vi.fn(async () => [
          {
            id: 'codex',
            kind: 'agent',
            type: 'codex',
            name: 'Codex',
            enabled: options.codexEnabled,
            capabilities: ['agent-runtime'],
            config: { provider: 'codex', engineId: 'codex' },
            status: 'ready',
            prerequisites: [],
          },
        ]),
      },
      appConfig: {},
      replaceTemplateVariables: (text: string) => text,
      framework: { createModel, createTempAgent },
      modelCatalog: undefined,
      activeAgents: new Map([['default', { id: 'station-agent' }]]),
      getAgentConfigurationRevision: () => 0,
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      agentSpecs: new Map(),
      memoryAdapters: new Map(),
    } as any);
    return { app, createModel, createTempAgent };
  };
  const post = (
    app: ReturnType<typeof routes>['app'],
    slug: string,
    model?: string,
  ) => {
    vi.mocked(prepareChatRequest).mockClear();
    vi.mocked(prepareChatRequest).mockImplementation(
      async () =>
        ({
          options: model ? { model } : {},
          resolvedProviderConn: null,
          injectContext: null,
          ragContext: null,
        }) as any,
    );
    return app.request(`/${slug}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: 'ping', options: model ? { model } : {} }),
    });
  };
  const refusal = (engine: string) =>
    expect.objectContaining({
      success: false,
      code: 'managed-policy-engine-refused',
      error: expect.stringContaining(
        `Acme's policy manages which engines run on this computer: ${engine} is not allowed`,
      ),
    });

  test.each([
    ['a disabled Codex Agent, no override', 'codex-lab', undefined, 'codex'],
    [
      'a disabled Codex Agent with options.model',
      'codex-lab',
      'gpt-5.4',
      'codex',
    ],
    ['the active Station agent', 'station', undefined, 'station-agent'],
  ])(
    'with no engine allowed, %s answers 403 and nothing starts',
    async (_name, slug, model, engine) => {
      install({ engines: { allowed: [] } });
      streamPrimaryAgentChat.mockClear();
      const { app, createModel, createTempAgent } = routes({
        codexEnabled: false,
      });
      const response = await post(app, slug, model);
      expect(response.status).toBe(403);
      expect(await json(response)).toEqual(refusal(engine));
      // Refused before the turn is prepared, as well as before it starts.
      expect(prepareChatRequest).not.toHaveBeenCalled();
      expect(streamPrimaryAgentChat).not.toHaveBeenCalled();
      expect(createModel).not.toHaveBeenCalled();
      expect(createTempAgent).not.toHaveBeenCalled();
    },
  );

  test('a model override does not move a disallowed engine onto Station’s runtime', async () => {
    install({ engines: { allowed: ['station-agent'] } });
    streamPrimaryAgentChat.mockClear();
    const { app, createTempAgent } = routes({ codexEnabled: false });
    const response = await post(app, 'codex-lab', 'gpt-5.4');
    expect(response.status).toBe(403);
    expect(await json(response)).toEqual(refusal('codex'));
    expect(createTempAgent).not.toHaveBeenCalled();
    expect(streamPrimaryAgentChat).not.toHaveBeenCalled();
  });

  test('control: with station-agent allowed, the active Station agent streams', async () => {
    install({ engines: { allowed: ['station-agent'] } });
    streamPrimaryAgentChat.mockClear();
    const { app } = routes({ codexEnabled: false });
    await post(app, 'station');
    expect(streamPrimaryAgentChat).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: 'station',
        agent: { id: 'station-agent' },
      }),
    );
  });

  test('control: an engine the user turned off, with no allow list, keeps its plain answer', async () => {
    install(undefined);
    streamPrimaryAgentChat.mockClear();
    const { app } = routes({ codexEnabled: false });
    const response = await post(app, 'codex-lab');
    expect(response.status).toBe(409);
    const body = await json(response);
    expect(body).not.toHaveProperty('code');
    expect(JSON.stringify(body)).not.toContain('policy');
    expect(streamPrimaryAgentChat).not.toHaveBeenCalled();
  });
});

describe('a message arriving during an Agent reload', () => {
  const reload = [
    'same',
    'changed',
    'deleted',
    'revoked',
    'unclear',
    'stop',
    'timeout',
  ];
  const lookup = [
    'same',
    'adopted',
    'explicit',
    'prior adoption',
    'changed',
    'approval changed',
    'revoked',
    'still checking',
    'stop',
    'timeout',
  ];
  test.each([
    ...reload.map((outcome) => ({ phase: 'reload', outcome })),
    ...lookup.map((outcome) => ({ phase: 'first lookup', outcome })),
    { phase: 'tool wait', outcome: 'revoked' },
  ])(
    'waits before preparation during $phase: $outcome',
    async ({ phase, outcome }) => {
      const assistant = phase === 'first lookup';
      const key = assistant ? 'default' : 'writer';
      const slug = assistant ? 'station' : 'writer';
      const adopted =
        assistant &&
        [
          'adopted',
          'explicit',
          'prior adoption',
          'changed',
          'approval changed',
          'revoked',
        ].includes(outcome);
      const adoption = { connectionId: 'codex' };
      let resume!: () => void;
      const writer = new Promise<void>((resolve) => {
        resume = resolve;
      });
      let reading = true;
      let entered!: () => void;
      const waiting = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const signal = new AbortController();
      const agentSpecs = new Map(
        assistant ? [] : [[key, { name: 'Writer', prompt: 'before' }]],
      );
      const activeAgents = new Map([[key, { id: 'old' }]]);
      const app = createChatRoutes({
        configLoader: { getLaunchabilityRevision: () => 0 },
        providerService: {
          getLaunchabilityRevision: () => 0,
          listProviderConnections: () => [],
        },
        getAgentConfigurationRevision: () =>
          reading ? (phase === 'reload' ? null : 0) : 2,
        waitForAgentTools:
          phase === 'tool wait'
            ? () => {
                entered();
                return writer;
              }
            : undefined,
        assistantEngineState: () => ({
          undecided: reading || outcome === 'still checking',
          choice: !reading && adopted ? 'codex' : undefined,
          bound: !reading && adopted ? 'codex' : undefined,
          adoption:
            outcome === 'prior adoption' ||
            (!reading && adopted && outcome !== 'explicit')
              ? adoption
              : undefined,
          settings: {
            defaultModel: '',
            systemPrompt:
              !reading && outcome === 'changed' ? 'after' : 'before',
            defaultApprovalMode:
              !reading && outcome === 'approval changed' ? 'never' : 'ask',
          },
        }),
        settleBuiltinEngine: () => {
          if (!assistant)
            throw new Error('An unrelated Agent waited for the Assistant');
          entered();
          return writer;
        },
        mayWriteChatConversation: async () => {
          if (reading) return true;
          if (outcome === 'unclear') return { unclear: ['chat-1.json'] };
          return outcome !== 'revoked';
        },
        agentConfigurationReload: () => {
          if (phase !== 'reload') return undefined;
          entered();
          return reading ? writer : undefined;
        },
        activeAgents,
        agentSpecs,
        agentTools: new Map(),
        memoryAdapters: new Map(),
        logger: {
          error: vi.fn(),
          warn: vi.fn(),
          info: vi.fn(),
          debug: vi.fn(),
        },
      } as unknown as RuntimeContext);
      streamPrimaryAgentChat
        .mockClear()
        .mockReturnValue(new Response('stream'));
      vi.mocked(prepareChatRequest).mockClear();
      if (outcome === 'timeout') vi.useFakeTimers();
      try {
        const response = app.request(`/${slug}/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            input: 'Hello',
            options: { conversationId: 'chat-1' },
          }),
          signal: signal.signal,
        });
        expect(
          await Promise.race([
            waiting.then(() => 'waiting'),
            Promise.resolve(response).then(() => 'answered'),
          ]),
        ).toBe('waiting');
        expect(prepareChatRequest).not.toHaveBeenCalled();
        if (outcome === 'stop') signal.abort();
        if (outcome === 'timeout') await vi.advanceTimersByTimeAsync(20_000);
        if (outcome === 'stop' || outcome === 'timeout') {
          const refused = await response;
          expect(refused.ok).toBe(false);
          if (outcome === 'timeout') {
            expect(refused.status).toBe(409);
            expect(await json(refused)).toMatchObject({
              code: 'agents_refreshing',
              error:
                "Your agents aren't ready yet. This message wasn't sent. Try again shortly.",
            });
          }
        }
        reading = false;
        if (adopted) activeAgents.delete(key);
        else activeAgents.set(key, { id: 'current' });
        if (outcome === 'deleted') {
          agentSpecs.delete(key);
          activeAgents.delete(key);
        } else if (!assistant) {
          agentSpecs.set(key, {
            name: 'Writer',
            prompt: outcome === 'changed' ? 'after' : 'before',
          });
        }
        resume();
        const result = await response;
        if (outcome === 'same') {
          expect(result.status).toBe(200);
          expect(streamPrimaryAgentChat).toHaveBeenCalledOnce();
          expect(streamPrimaryAgentChat).toHaveBeenCalledWith(
            expect.objectContaining({ agent: activeAgents.get(key) }),
          );
        } else {
          if (outcome === 'revoked') expect(result.status).toBe(404);
          if (outcome === 'unclear') {
            expect(result.status).toBe(409);
            expect(await json(result)).toMatchObject({
              success: false,
              code: 'chat-owner-unreadable',
              error: expect.stringContaining('chat-1.json'),
            });
          }
          if (outcome === 'adopted') {
            expect(result.status).toBe(409);
            expect(await json(result)).toEqual({
              success: false,
              error: expect.stringContaining(
                "POST /api/orchestration/chat with the current Environment and Agent 'station'",
              ),
            });
          }
          if (outcome === 'still checking') {
            expect(result.status).toBe(409);
            expect(await json(result)).toMatchObject({
              code: 'agents_refreshing',
              error:
                "Your agents aren't ready yet. This message wasn't sent. Try again shortly.",
            });
          }
          if (
            [
              'deleted',
              'changed',
              'explicit',
              'prior adoption',
              'approval changed',
            ].includes(outcome)
          ) {
            expect(result.status).toBe(409);
            expect(await json(result)).toMatchObject({
              code: 'agent_configuration_changed',
              error:
                "Your agents changed just now, so this wasn't sent. Send it again.",
            });
          }
          expect(prepareChatRequest).not.toHaveBeenCalled();
          expect(streamPrimaryAgentChat).not.toHaveBeenCalled();
        }
      } finally {
        reading = false;
        resume();
        vi.useRealTimers();
      }
    },
  );
});
