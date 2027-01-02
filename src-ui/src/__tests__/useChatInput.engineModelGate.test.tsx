/**
 * @vitest-environment jsdom
 *
 * The composer's model button is gated by the engine capability matrix, but
 * the hook used to resolve that matrix from the chat state's bare provider
 * string (`{ type: provider }`) — a value like 'opencode-runtime' that names
 * no engine — so every external engine fell to the unknown matrix, rendered
 * the button disabled, and titled it "does not support model selection"
 * (caught live by the new-chat provider-managed E2E lane; the fixtures here
 * are that lane's own connection shapes). Station-mode chats hit the same
 * hole through model-connection ids ('ollama-local') that name no engine
 * either. The fix threads the caller's resolved connection (canonical
 * `engineId`) into the resolver and short-circuits Station-mode chats to the
 * station matrix.
 */

import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import {
  type AgentConnectionView,
  EXECUTION_MODE,
} from '@kontourai/station-contracts/tool';
import type { EngineModeMutationResult } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { setSessionEngineMode } = vi.hoisted(() => ({
  setSessionEngineMode: vi.fn(),
}));

let mockAgent: unknown = null;
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgent: () => mockAgent,
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('@kontourai/station-sdk/client/session-engine-mode', () => ({
  setSessionEngineMode,
}));

vi.mock('@kontourai/station-sdk', () => ({
  useSkillsQuery: () => ({ data: [] }),
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useProviderCommandsQuery: () => ({ data: [], refetch: async () => {} }),
  useRunSkill: () => ({ mutateAsync: vi.fn() }),
  useSkillDetailReader: () => vi.fn(),
  agentMcpPromptsQueryKey: (slug: string) => ['agent-mcp-prompts', slug],
  runAgentMcpPrompt: vi.fn(),
  useAgentMcpPromptsQuery: () => ({ data: undefined }),
}));

vi.mock('../contexts/ActiveChatsContext', async () => {
  const { activeChatsStore } = await import('../contexts/active-chats-store');
  return {
    useActiveChatActions: () => ({
      updateChat: activeChatsStore.updateChat.bind(activeChatsStore),
      clearInput: activeChatsStore.clearInput.bind(activeChatsStore),
      addEphemeralMessage:
        activeChatsStore.addEphemeralMessage.bind(activeChatsStore),
    }),
    useActiveChatSelector: (
      sessionId: string,
      selector: (s: unknown) => unknown,
    ) => selector(activeChatsStore.getSnapshot()[sessionId] || null),
  };
});

vi.mock('../hooks/useActiveChatSessions', () => ({
  useSendMessage: () => vi.fn(),
  useCancelMessage: () => vi.fn(),
}));

import type { AgentData } from '../contexts/AgentsContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { useChatInput } from '../hooks/useChatInput';
import { resolveBindingStatus } from '../utils/execution';
import type { SelectableModel } from '../utils/modelCapabilities';

const SESSION_ID = 'engine-model-gate-session';

// The new-chat provider-managed E2E lane's OpenCode runtime connection,
// verbatim shape: canonical engineId present, type is the '<id>-runtime'
// convention that names no engine on its own.
const opencodeConnection = {
  id: engineConnectionId('opencode'),
  engineId: 'opencode',
  kind: 'agent',
  type: 'opencode-runtime',
  name: 'OpenCode',
  enabled: true,
  capabilities: ['acp'],
  prerequisites: [],
  setup: { state: 'ready', detected: true, configured: true },
  config: {},
  status: 'ready',
  runtimeCatalog: {
    source: 'live' as const,
    models: [
      {
        id: 'opencode/big-pickle',
        name: 'Big Pickle',
        originalId: 'opencode/big-pickle',
      },
    ],
    builtInModels: [],
  },
} satisfies AgentConnectionView & { engineId: string };

// The new-chat provider-managed E2E lane's model-connection shape: a
// user-chosen id and kind 'model' — nothing here names an engine.
const ollamaConnection = {
  id: 'ollama-local',
  kind: 'model',
  type: 'ollama',
  name: 'Local Ollama',
  enabled: true,
  status: 'ready',
  capabilities: ['llm'],
  config: {},
  runtimeCatalog: {
    source: 'live' as const,
    models: [{ id: 'llama3.2', name: 'Llama 3.2', originalId: 'llama3.2' }],
    builtInModels: [],
  },
};

const opencodeAgent = {
  slug: 'opencode',
  name: 'OpenCode',
  execution: {
    agentConnectionId: 'opencode',
    runtimeOptions: { executionMode: EXECUTION_MODE.EXTERNAL },
  },
} as unknown as AgentData;

const bigPickle = {
  id: 'opencode/big-pickle',
  name: 'Big Pickle',
  originalId: 'opencode/big-pickle',
} satisfies SelectableModel;

function renderChatInput(options: {
  runtimeConnection?: typeof opencodeConnection | null;
  bindingStatus?: ReturnType<typeof resolveBindingStatus>;
  availableModels?: SelectableModel[];
  modelsUnchecked?: boolean;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(
    () =>
      useChatInput({
        apiBase: 'http://station.test',
        sessionId: SESSION_ID,
        agentSlug: (mockAgent as AgentData | null)?.slug ?? null,
        conversationId: 'conv-1',
        availableModels: options.availableModels ?? [bigPickle],
        bindingStatus: options.bindingStatus,
        runtimeConnection: options.runtimeConnection,
        modelsUnchecked: options.modelsUnchecked,
      }),
    { wrapper },
  );
}

describe('useChatInput engine capability model gate', () => {
  beforeEach(() => {
    localStorage.clear();
    activeChatsStore.removeChat(SESSION_ID);
  });

  afterEach(() => {
    activeChatsStore.removeChat(SESSION_ID);
    localStorage.clear();
    vi.clearAllMocks();
  });

  describe('the line about the chosen model', () => {
    const chosen = (patch: Record<string, unknown>) => {
      mockAgent = opencodeAgent;
      activeChatsStore.initChat(SESSION_ID, {
        agentSlug: 'opencode',
        agentName: 'OpenCode',
        title: 'Notice',
      });
      activeChatsStore.updateChat(SESSION_ID, patch);
    };

    test('says the choice is kept only when a failed list does not name it', () => {
      chosen({ requestedModel: 'claude-opus-5-6' });
      const notice = (modelsUnchecked: boolean, models = [bigPickle]) =>
        renderChatInput({
          runtimeConnection: opencodeConnection,
          modelsUnchecked,
          availableModels: models,
        }).result.current.modelNotice;
      expect(notice(true)).toBe(
        'Couldn’t check the model list. Your choice is kept.',
      );
      expect(notice(false)).toBeUndefined();
      expect(
        notice(true, [{ ...bigPickle, id: 'claude-opus-5-6' }]),
      ).toBeUndefined();
      // Nothing chosen: there is no choice to keep.
      chosen({ requestedModel: null });
      expect(notice(true)).toBeUndefined();
    });

    test.each([
      ['gpt-5', 'gpt-5'],
      ['gpt-5.1', 'gpt-5-1'],
      ['claude-opus-5', 'opus-5'],
      ['claude-opus-5-5', 'claude-opus-5.5'],
    ])('stays quiet when %s is still running as %s', (droppedModel, model) => {
      chosen({ requestedModel: null, droppedModel, model });
      expect(renderChatInput({}).result.current.modelNotice).toBeUndefined();
    });

    test('names the providers when the same model moves between them', () => {
      chosen({
        requestedModel: null,
        droppedModel: 'west/gpt-5',
        model: 'east/gpt-5',
      });
      const route = (providerId: string) => ({
        id: `${providerId}/gpt-5`,
        name: 'GPT 5',
        catalogRoute: { providerId, modelId: 'gpt-5', displayName: 'GPT 5' },
      });
      const { result } = renderChatInput({
        availableModels: [
          { ...route('west'), available: false },
          route('east'),
        ],
      });
      expect(result.current.modelNotice).toBe(
        'GPT 5 is no longer offered by west. Using GPT 5 from east.',
      );
    });

    test('names the model that the new default resolves to', () => {
      chosen({ requestedModel: null, droppedModel: 'gpt-5', model: 'default' });
      const { result } = renderChatInput({
        availableModels: [
          { id: 'default', name: 'Default', resolvedModel: 'claude-opus-5' },
          { id: 'claude-opus-5', name: 'Opus 5' },
        ],
      });
      expect(result.current.modelNotice).toBe(
        'GPT 5 is no longer offered. Using Opus 5.',
      );
    });

    test('keeps the fallback notice when no model was reported', () => {
      chosen({ requestedModel: null, droppedModel: 'gpt-5' });
      expect(renderChatInput({}).result.current.modelNotice).toBe(
        'GPT 5 is no longer offered. Using the default model.',
      );
    });

    test('names a model that is gone and its replacement until the next pick', () => {
      chosen({
        requestedModel: null,
        droppedModel: 'claude-opus-5',
        model: 'claude-sonnet-5-6',
      });
      const { result, rerender } = renderChatInput({
        runtimeConnection: opencodeConnection,
      });
      expect(result.current.modelNotice).toBe(
        'Claude Opus 5 is no longer offered. Using Claude Sonnet 5.6.',
      );
      act(() => result.current.handleModelSelect(bigPickle));
      rerender();
      expect(result.current.modelNotice).toBeUndefined();
    });
  });

  function renderModeChange(started = true) {
    mockAgent = opencodeAgent;
    activeChatsStore.initChat(SESSION_ID, {
      agentSlug: 'opencode',
      agentName: 'OpenCode',
      title: 'Mode',
    });
    activeChatsStore.updateChat(SESSION_ID, {
      orchestrationSessionStarted: started,
      currentSessionId: 'thread-before-change',
      currentModeId: 'build',
      providerOptions: { mode: 'build', effort: 'high' },
    });
    return renderChatInput({ runtimeConnection: opencodeConnection }).result;
  }

  test('applies the confirmed live mode to the exact session', async () => {
    const result = renderModeChange();
    setSessionEngineMode.mockResolvedValueOnce({
      state: 'applied',
      modeId: 'plan',
    });
    await act(() => result.current.handleAcpSessionModeChange('plan'));
    expect(setSessionEngineMode).toHaveBeenCalledExactlyOnceWith(
      'http://station.test',
      'thread-before-change',
      'plan',
      { requestScope: undefined },
    );
    expect(activeChatsStore.getSnapshot()[SESSION_ID]).toMatchObject({
      currentModeId: 'plan',
      providerOptions: { mode: 'plan', effort: 'high' },
    });
  });

  test.each<{ outcome: EngineModeMutationResult; message: RegExp }>([
    { outcome: { state: 'refused', reason: 'busy' }, message: /current turn/ },
    { outcome: { state: 'unsupported' }, message: /Update Station/ },
    { outcome: { state: 'indeterminate' }, message: /confirmed/ },
    {
      outcome: { state: 'refused', reason: 'session-unavailable' },
      message: /session/,
    },
  ])(
    'keeps the confirmed mode when the live request returns $outcome.state',
    async ({ outcome, message }) => {
      const result = renderModeChange();
      setSessionEngineMode.mockResolvedValueOnce(outcome);
      await act(async () => {
        expect(await result.current.handleAcpSessionModeChange('plan')).toMatch(
          message,
        );
      });
      expect(activeChatsStore.getSnapshot()[SESSION_ID]?.currentModeId).toBe(
        'build',
      );
      expect(setSessionEngineMode).toHaveBeenCalledOnce();
    },
  );

  test('ignores the live acknowledgement after the current session is replaced', async () => {
    const result = renderModeChange();
    let resolveMode!: (value: EngineModeMutationResult) => void;
    setSessionEngineMode.mockReturnValueOnce(
      new Promise<EngineModeMutationResult>((resolve) => {
        resolveMode = resolve;
      }),
    );
    await act(async () => {
      const pending = result.current.handleAcpSessionModeChange('plan');
      activeChatsStore.updateChat(SESSION_ID, {
        currentSessionId: 'replacement',
      });
      resolveMode({ state: 'applied', modeId: 'plan' });
      await pending;
    });
    expect(activeChatsStore.getSnapshot()[SESSION_ID]?.currentModeId).toBe(
      'build',
    );
  });

  test('explains why the mode cannot change before the session starts', async () => {
    const result = renderModeChange(false);
    await act(async () => {
      expect(await result.current.handleAcpSessionModeChange('plan')).toMatch(
        /start the session/,
      );
    });
    expect(setSessionEngineMode).not.toHaveBeenCalled();
  });

  test('changes and clears a speed tier without retaining the legacy Fast override', () => {
    mockAgent = null;
    activeChatsStore.initChat(SESSION_ID, {
      agentSlug: 'station',
      agentName: 'Station',
      title: 'Speed',
    });
    activeChatsStore.updateChat(SESSION_ID, {
      providerOptions: { fastMode: true, reasoningEffort: 'high' },
    });
    const { result } = renderChatInput({ runtimeConnection: null });
    act(() =>
      result.current.handleModelRuntimeOptionChange('serviceTier', 'ultrafast'),
    );
    expect(
      activeChatsStore.getSnapshot()[SESSION_ID]?.requestedProviderOptions,
    ).toEqual({ reasoningEffort: 'high', serviceTier: 'ultrafast' });
    act(() => result.current.handleModelRuntimeOptionChange('effort', 'low'));
    expect(
      activeChatsStore.getSnapshot()[SESSION_ID]?.requestedProviderOptions,
    ).toEqual({ effort: 'low', serviceTier: 'ultrafast' });
    act(() =>
      result.current.handleModelRuntimeOptionChange('effort', undefined),
    );
    expect(
      activeChatsStore.getSnapshot()[SESSION_ID]?.requestedProviderOptions,
    ).toEqual({ serviceTier: 'ultrafast' });
    act(() =>
      result.current.handleModelRuntimeOptionChange('serviceTier', null),
    );
    expect(
      activeChatsStore.getSnapshot()[SESSION_ID]?.requestedProviderOptions,
    ).toEqual({ serviceTier: null });
  });

  test('a Station-mode chat backed by a user-named provider can select models', () => {
    mockAgent = null;
    activeChatsStore.initChat(SESSION_ID, {
      agentSlug: 'station',
      agentName: 'Station',
      title: 'gate test',
    });
    activeChatsStore.updateChat(SESSION_ID, {
      executionMode: EXECUTION_MODE.STATION,
      // A model connection id is user-named ('ollama-local', not the
      // 'ollama-runtime' the resolver's managed-id allowlist expects) and
      // names no engine; Station-engine-ness lives on the execution mode.
      agentConnectionId: 'ollama-local',
      provider: 'ollama',
      model: 'llama3.2',
    });
    // bindingStatus the way the dock builds it: with the model connection.
    const bindingStatus = resolveBindingStatus({
      agent: null,
      chatState: activeChatsStore.getSnapshot()[SESSION_ID],
      runtimeConnection: ollamaConnection as unknown as Parameters<
        typeof resolveBindingStatus
      >[0]['runtimeConnection'],
      globalModels: [
        { id: 'llama3.2', name: 'Llama 3.2', originalId: 'llama3.2' },
      ],
    });
    const { result } = renderChatInput({
      runtimeConnection: null,
      bindingStatus,
      availableModels: [
        { id: 'llama3.2', name: 'Llama 3.2', providerId: 'ollama-local' },
      ],
    });
    expect(result.current.modelSelectionReason).toBeUndefined();
    expect(result.current.canModelSelect).toBe(true);
  });

  test('a reopened Station chat can select a model without a saved provider', () => {
    mockAgent = null;
    activeChatsStore.initChat(SESSION_ID, {
      agentSlug: 'station',
      agentName: 'Station',
      title: 'Reopened chat',
    });
    activeChatsStore.updateChat(SESSION_ID, {
      conversationId: 'conv-1',
      executionMode: EXECUTION_MODE.STATION,
      model: 'scripted-echo',
    });
    const availableModels = ['scripted-echo', 'scripted-showcase'].map(
      (id) => ({
        id,
        name: id,
        providerId: 'ollama-local',
        providerType: 'ollama',
      }),
    );
    const { result } = renderChatInput({ availableModels });
    expect(result.current.canModelSelect).toBe(true);
    act(() => result.current.handleModelSelect(availableModels[1]));
    expect(activeChatsStore.getSnapshot()[SESSION_ID]).toMatchObject({
      requestedModel: 'scripted-showcase',
      providerId: 'ollama-local',
    });
  });

  test.each([
    { provider: 'acp', connectionEngine: 'acp', available: false },
    { provider: 'opencode', connectionEngine: 'opencode', available: true },
    { provider: 'acp', connectionEngine: 'opencode', available: false },
  ])(
    'an existing $provider conversation on $connectionEngine follows its retained model override capability',
    ({ provider, connectionEngine, available }) => {
      mockAgent = opencodeAgent;
      activeChatsStore.initChat(SESSION_ID, {
        agentSlug: 'opencode',
        agentName: 'OpenCode',
        title: 'Model switch',
      });
      activeChatsStore.updateChat(SESSION_ID, {
        executionMode: EXECUTION_MODE.EXTERNAL,
        provider,
        agentConnectionId: 'opencode',
      });
      const runtimeConnection = {
        ...opencodeConnection,
        engineId: connectionEngine,
      };
      const bindingStatus = resolveBindingStatus({
        agent: opencodeAgent,
        chatState: activeChatsStore.getSnapshot()[SESSION_ID],
        runtimeConnection,
        globalModels: [bigPickle],
      });
      const { result } = renderChatInput({
        runtimeConnection,
        bindingStatus,
      });
      expect(result.current.canModelSelect).toBe(available);
    },
  );

  test('a chat with no connection and an engine-less provider stays honestly gated', () => {
    mockAgent = opencodeAgent;
    activeChatsStore.initChat(SESSION_ID, {
      agentSlug: 'opencode',
      agentName: 'OpenCode',
      title: 'gate test',
    });
    activeChatsStore.updateChat(SESSION_ID, {
      executionMode: EXECUTION_MODE.EXTERNAL,
      agentConnectionId: 'opencode',
      provider: 'opencode-runtime',
    });
    const { result } = renderChatInput({ runtimeConnection: null });
    // Without engine identity the unknown matrix must still refuse — the
    // fix adds identity, it must not invent capability.
    expect(result.current.canModelSelect).toBe(false);
  });

  test('keeps reported speed controls available without effort or model-selection flags', () => {
    mockAgent = null;
    activeChatsStore.initChat(SESSION_ID, {
      agentSlug: 'station',
      agentName: 'Station',
      title: 'Speed only',
    });
    activeChatsStore.updateChat(SESSION_ID, {
      executionMode: EXECUTION_MODE.STATION,
    });
    const bindingStatus = resolveBindingStatus({ agent: null });
    const { result } = renderChatInput({
      runtimeConnection: null,
      bindingStatus: {
        ...bindingStatus,
        capabilityState: {
          ...bindingStatus.capabilityState,
          model_selection: false,
        },
      },
      availableModels: [
        {
          ...bigPickle,
          providerId: 'ollama-local',
          capabilities: {
            serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }],
          },
        },
      ],
    });
    expect(result.current.canModelSelect).toBe(true);
  });
});
