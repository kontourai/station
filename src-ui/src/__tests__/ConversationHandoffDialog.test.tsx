import { ChatWorkspacePreviewContext } from '../app-shell/chat-workspace-preview';
// @vitest-environment jsdom

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  CONVERSATION_HANDOFF_CARRIED_FIELDS,
  CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE,
  CONVERSATION_HANDOFF_RESET_FIELDS,
} from '@kontourai/station-contracts/orchestration';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type React from 'react';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  ConversationHandoffDialog,
  ENGINE_SWITCH_CATCH_UP_MESSAGE,
  HANDOFF_CATCH_UP_MESSAGE,
  HANDOFF_KEEPS_SUMMARY,
  HANDOFF_STARTS_FRESH_SUMMARY,
  handoffStatusFeedback,
} from '../components/chat-dock/ConversationHandoffDialog';
import { acceptConversationHandoffUiState } from '../components/chat-dock/conversationHandoffUiState';
import { useConversationBoundaryDialogs } from '../components/chat-dock/useConversationBoundaryDialogs';
import type { AgentData } from '../contexts/AgentsContext';
import {
  hydrateActiveChats,
  serializeActiveChats,
} from '../contexts/active-chats-state';
import { dispatchForeground } from '../lib/foregroundMessageDispatch';
import type { ChatSession } from '../types';

const handoffExecutionMessage = vi.fn();
const sendExecutionMessage = vi.fn();
const getConversationHandoffStatus = vi.fn();
const useNewChatSelectionModel = vi.fn();
// The selection model the running test configured, for a test that changes
// one member of it. Reads the mock's configured value; not a hook call.
const currentSelection = () =>
  useNewChatSelectionModel.getMockImplementation()?.();
const fenceConversationHandoff = vi.fn(
  async (_input: unknown, effect: () => Promise<unknown>) => ({
    status: 'completed',
    value: await effect(),
  }),
);

// The real module stays underneath: `userFacingErrorMessage` reads
// `StationHttpError` from it, and one test builds a refusal with the real
// fetcher.
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  sendExecutionMessage: (...args: unknown[]) => sendExecutionMessage(...args),
  handoffExecutionMessage: (...args: unknown[]) =>
    handoffExecutionMessage(...args),
  getConversationHandoffStatus: (...args: unknown[]) =>
    getConversationHandoffStatus(...args),
}));
vi.mock('../lib/outboundQueue', () => ({
  outboundDispatch: {
    fenceConversationHandoff: (...args: unknown[]) =>
      fenceConversationHandoff(...(args as [unknown, () => Promise<unknown>])),
  },
}));
// Chat workspace off: the dialog keeps main's layout.
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set<string>(),
}));
vi.mock('../hooks/useNewChatSelectionModel', () => ({
  useNewChatSelectionModel: (...args: unknown[]) =>
    useNewChatSelectionModel(...args),
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useConversationContextBoundaryStatusQuery: () => ({ data: undefined }),
}));
vi.mock('../hooks/useOutboundQueueSnapshot', () => ({
  useOutboundQueueSnapshot: () => ({ status: 'ready', turns: [] }),
}));

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
});

const claude = {
  slug: 'claude',
  name: 'Claude',
  available: true,
  engineDisplayName: 'Claude Code',
  engineId: 'claude',
  execution: { agentConnectionId: 'claude' },
};
const codex = {
  slug: 'codex',
  name: 'Codex reviewer',
  available: true,
  engineDisplayName: 'Codex',
  engineId: 'codex',
  execution: { agentConnectionId: 'codex' },
};
const unavailable = {
  slug: 'offline',
  name: 'Offline Agent',
  available: false,
  execution: { agentConnectionId: 'offline' },
};
const connections = ['claude', 'codex'].map((id) => ({
  id,
  kind: 'agent',
  enabled: true,
  status: 'ready',
  capabilities: ['agent-runtime'],
}));

function receipt(target = codex) {
  return {
    handoff: {
      predecessorSessionId: 'session-a',
      sessionId: 'session-b',
      currentSessionId: 'session-b',
      outcome: 'created',
      target: {
        agentId: target.slug,
        engine: { kind: 'connection', connectionId: target.slug },
        modelId: 'gpt-5',
      },
      carried: [
        'authorizedTranscript',
        'ownerTenantWorkspace',
        'targetAgentModel',
      ],
      reset: ['providerNativeCursor', 'toolState'],
    },
  };
}

function acceptedStatus() {
  const handoff = receipt().handoff;
  return {
    conversationId: 'conversation-a',
    currentSessionId: handoff.currentSessionId,
    status: 'accepted',
    marker: {
      predecessorSessionId: handoff.predecessorSessionId,
      sessionId: handoff.sessionId,
      idempotencyKey: 'handoff-key',
      targetAgentId: 'codex',
      targetConnectionId: 'codex',
      targetModelId: 'gpt-5',
      createdAt: '2026-08-24T00:00:00.000Z',
      carried: handoff.carried,
      reset: handoff.reset,
    },
  };
}

function renderDialog(
  currentAgentId = 'claude',
  apiBase = 'http://station.test',
  agents = [claude, codex, unavailable],
  conversationId = 'conversation-a',
  extra: Partial<React.ComponentProps<typeof ConversationHandoffDialog>> = {},
  chatWorkspace = false,
) {
  const onAccepted = vi.fn();
  const onClose = vi.fn();
  const onDispatchStarted = vi.fn();
  const onDefiniteFailure = vi.fn();
  const view = render(
    <ChatWorkspacePreviewContext.Provider
      value={{
        enabled: chatWorkspace,
        foldLeft: false,
        foldRight: false,
        foldSidebar: false,
        spanDock: false,
        workspaceWidth: 1000,
      }}
    >
      <ConversationHandoffDialog
        apiBase={apiBase}
        conversationId={conversationId}
        sessionId="session-a"
        currentAgentId={currentAgentId}
        projectSlug="project-a"
        agents={agents as never}
        projects={[{ slug: 'project-a', name: 'Project A' }] as never}
        initialMessage="follow up"
        attachments={[]}
        onAccepted={onAccepted}
        onDispatchStarted={onDispatchStarted}
        onDefiniteFailure={onDefiniteFailure}
        onClose={onClose}
        {...extra}
      />
    </ChatWorkspacePreviewContext.Provider>,
  );
  return {
    ...view,
    onAccepted,
    onClose,
    onDispatchStarted,
    onDefiniteFailure,
  };
}

describe('ConversationHandoffDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    fenceConversationHandoff.mockImplementation(
      async (_input: unknown, effect: () => Promise<unknown>) => ({
        status: 'completed',
        value: await effect(),
      }),
    );
    useNewChatSelectionModel.mockReturnValue({
      agentConnections: connections,
      selectedProjectConfig: { agents: ['claude', 'codex', 'offline'] },
      stillAnsweringFor: () => [],
      modelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
      executionModelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
      defaultEffectiveModelForAgent: () => ({
        id: 'gpt-5',
        source: 'agent default',
      }),
    });
  });

  test('staging confirms the context disclosure and closes without dispatching', () => {
    const onStage = vi.fn();
    const prepareDraft = vi.fn();
    const dialog = renderDialog(
      'claude',
      'http://station.test',
      [claude, codex],
      'conversation-a',
      {
        onStage,
        prepareDraft,
      },
    );
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    expect(
      screen.getByText(
        'Send starts a fresh Session with recent conversation text.',
      ),
    ).toBeDefined();
    fireEvent.click(
      screen.getByRole('button', { name: 'Use Codex reviewer on Send' }),
    );
    expect(onStage).toHaveBeenCalledWith(codex, undefined, undefined, false);
    expect(dialog.onClose).toHaveBeenCalledTimes(1);
    expect(prepareDraft).not.toHaveBeenCalled();
    expect(handoffExecutionMessage).not.toHaveBeenCalled();
  });

  test('a workspace model choice stages an engine switch for the next Send', () => {
    const onStage = vi.fn();
    const prepareDraft = vi.fn();
    const dialog = renderDialog(
      'claude',
      'http://station.test',
      [claude, codex],
      'conversation-a',
      {
        initialMessage: '',
        executionPreset: { executionAgentId: 'codex', modelId: 'gpt-5' },
        onStage,
        prepareDraft,
      },
      true,
    );
    const confirm = screen.getByRole('dialog', { name: 'Switch agent' });
    expect(
      within(confirm)
        .getByRole('button', { name: 'Details' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(
      within(confirm).getByText(/approvals given in this chat/),
    ).toBeTruthy();
    fireEvent.click(
      within(confirm).getByRole('button', { name: /^Use .* on Send$/ }),
    );
    expect(onStage).toHaveBeenCalledWith(claude, codex, 'gpt-5', false);
    expect(dialog.onClose).toHaveBeenCalledTimes(1);
    expect(prepareDraft).not.toHaveBeenCalled();
    expect(handoffExecutionMessage).not.toHaveBeenCalled();
  });

  test('a chosen model survives an engine that has not told its models yet', () => {
    const list = [
      { id: 'gpt-5', name: 'GPT-5' },
      { id: 'gpt-6', name: 'GPT-6' },
    ];
    const answered = {
      ...useNewChatSelectionModel(),
      stillAnsweringFor: () => [],
      modelsForAgent: () => list,
      executionModelsForAgent: () => list,
      modelsLoading: false,
    };
    useNewChatSelectionModel.mockReturnValue({
      ...answered,
      stillAnsweringFor: () => [{ id: 'codex', name: 'Codex', noAnswer: true }],
      modelsForAgent: () => [],
      executionModelsForAgent: () => [],
    });
    renderDialog(
      'claude',
      'http://station.test',
      [claude, codex],
      'conversation-a',
      { executionPreset: { executionAgentId: 'codex', modelId: 'gpt-6' } },
    );
    useNewChatSelectionModel.mockReturnValue(answered);
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByRole('dialog').textContent).toContain('GPT-6');
  });

  test('a chosen model survives a list that loads after the dialog opens', () => {
    const list = [
      { id: 'gpt-5', name: 'GPT-5' },
      { id: 'gpt-6', name: 'GPT-6' },
    ];
    const loaded = {
      ...useNewChatSelectionModel(),
      stillAnsweringFor: () => [],
      modelsForAgent: () => list,
      executionModelsForAgent: () => list,
      modelsLoading: false,
    };
    useNewChatSelectionModel.mockReturnValue({
      ...loaded,
      stillAnsweringFor: () => [],
      modelsForAgent: () => [],
      executionModelsForAgent: () => [],
      modelsLoading: true,
    });
    renderDialog(
      'claude',
      'http://station.test',
      [claude, codex],
      'conversation-a',
      { executionPreset: { executionAgentId: 'codex', modelId: 'gpt-6' } },
    );
    useNewChatSelectionModel.mockReturnValue(loaded);
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    // Not the default, which is first in the list.
    expect(screen.getByRole('dialog').textContent).toContain('GPT-6');
  });

  test('engine selection keeps the authored Agent through handoff, response loss, reload and acceptance', async () => {
    const profile: AgentData = {
      slug: agentId('reviewer'),
      name: 'Security reviewer',
      available: true,
      definitionFingerprint: 'owned-profile-v1',
      execution: { agentConnectionId: engineConnectionId('claude') },
    };
    const binding: AgentData = {
      slug: agentId('codex'),
      name: 'Codex',
      executionDefault: true,
      execution: { agentConnectionId: engineConnectionId('codex') },
    };
    const session: ChatSession = {
      id: 'chat-override',
      agentSlug: profile.slug,
      agentName: profile.name,
      conversationId: 'conversation-override',
      currentSessionId: 'session-a',
      status: 'idle',
      messages: [],
      input: '',
      inputHistory: [],
      attachments: [],
      queuedMessages: [],
      title: 'Review',
      source: 'manual',
      createdAt: 1,
      updatedAt: 1,
    };
    const accepted = vi.fn();
    const overrideReceipt = {
      ...receipt().handoff,
      target: {
        agentId: profile.slug,
        executionAgentId: binding.slug,
        expectedDefinitionFingerprint: 'accepted-profile-v1',
        provider: 'codex',
        engine: {
          kind: 'connection' as const,
          connectionId: engineConnectionId('codex'),
        },
        modelId: 'gpt-5',
      },
    };
    handoffExecutionMessage
      .mockRejectedValueOnce(new TypeError('response lost'))
      .mockResolvedValueOnce({ handoff: overrideReceipt });
    function Composer() {
      const dialogs = useConversationBoundaryDialogs({
        apiBase: 'http://station.test',
        activeSession: session,
        allSessions: [session],
      });
      return (
        <>
          <button
            type="button"
            onClick={() =>
              dialogs.openExecutionHandoff({
                id: 'gpt-5',
                name: 'GPT-5',
                executionAgentId: binding.slug,
              })
            }
          >
            Choose Codex engine
          </button>
          <button type="button" onClick={() => dialogs.openExecutionHandoff()}>
            Use Agent defaults
          </button>
          {dialogs.handoffSource && (
            <ConversationHandoffDialog
              apiBase="http://station.test"
              conversationId={session.conversationId!}
              sessionId={session.id}
              currentAgentId={profile.slug}
              executionPreset={dialogs.handoffSource.executionPreset}
              agents={[profile, binding]}
              projects={[]}
              initialMessage="Review the actual draft"
              attachments={[]}
              onAccepted={({ target, receipt: result }) => {
                const patch = acceptConversationHandoffUiState(
                  {
                    ...session,
                    expectedDefinitionFingerprint: 'predecessor-hash',
                  },
                  target,
                  result,
                  binding,
                );
                const [stored] = serializeActiveChats({
                  [session.id]: { ...session, ...patch },
                });
                accepted(hydrateActiveChats([stored])[session.id]);
              }}
              onDispatchStarted={() => {}}
              onDefiniteFailure={() => {}}
              onClose={() => {}}
            />
          )}
        </>
      );
    }
    const first = render(<Composer />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Choose Codex engine' }),
    );
    // The composer's draft is the first turn; there is no field to retype it.
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(
      screen.getByText('Your draft is sent as the first message.'),
    ).toBeTruthy();
    // The primary action names the change, not the Agent being kept.
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Codex' }));
    await waitFor(() => screen.getByRole('button', { name: 'Retry safely' }));
    const firstRequest = handoffExecutionMessage.mock.calls[0][2];
    expect(firstRequest).toMatchObject({
      message: 'Review the actual draft',
      target: {
        agent: {
          kind: 'agent-execution-override',
          agent: 'reviewer',
          executionAgent: 'codex',
          expectedDefinitionFingerprint: 'owned-profile-v1',
        },
        model: { override: 'gpt-5' },
      },
    });
    first.unmount();
    profile.definitionFingerprint = 'edited-after-response-loss';
    const restored = render(<Composer />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Choose Codex engine' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry safely' }));
    await waitFor(() => expect(accepted).toHaveBeenCalledOnce());
    expect(handoffExecutionMessage.mock.calls[1][2]).toEqual(firstRequest);
    expect(accepted.mock.calls[0][0]).toMatchObject({
      agentSlug: 'reviewer',
      executionAgentId: 'codex',
      expectedDefinitionFingerprint: 'accepted-profile-v1',
      provider: 'codex',
      agentConnectionId: 'codex',
      model: 'gpt-5',
      currentSessionId: 'session-b',
    });
    const continued = accepted.mock.calls[0][0];
    await dispatchForeground({
      apiBase: 'http://station.test',
      sessionId: session.id,
      agentSlug: continued.agentSlug,
      executionAgentId: continued.executionAgentId,
      expectedDefinitionFingerprint: continued.expectedDefinitionFingerprint,
      message: 'Follow up on that review',
      clientTurnId: 'follow-up',
    });
    expect(sendExecutionMessage.mock.calls[0][1].target.agent).toEqual({
      kind: 'agent-execution-override',
      agent: 'reviewer',
      executionAgent: 'codex',
      expectedDefinitionFingerprint: 'accepted-profile-v1',
    });
    restored.unmount();
    session.executionAgentId = binding.slug;
    session.expectedDefinitionFingerprint = 'accepted-profile-v1';
    handoffExecutionMessage.mockResolvedValueOnce({
      handoff: {
        ...overrideReceipt,
        target: {
          agentId: profile.slug,
          provider: 'claude',
          engine: {
            kind: 'connection',
            connectionId: engineConnectionId('claude'),
          },
        },
      },
    });
    render(<Composer />);
    fireEvent.click(screen.getByRole('button', { name: 'Use Agent defaults' }));
    expect(
      screen.getByRole('button', { name: /^Model / }).textContent,
    ).toContain('Agent default');
    // The composer's draft is the first turn; there is no field to retype it.
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(
      screen.getByText('Your draft is sent as the first message.'),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Switch to default engine' }),
    );
    await waitFor(() => expect(accepted).toHaveBeenCalledTimes(2));
    expect(handoffExecutionMessage.mock.calls[2][2].target.agent).toBe(
      'reviewer',
    );
    expect(handoffExecutionMessage.mock.calls[2][2].target).not.toHaveProperty(
      'model',
    );
    expect(accepted.mock.calls[1][0].executionAgentId).toBeUndefined();
    expect(
      accepted.mock.calls[1][0].expectedDefinitionFingerprint,
    ).toBeUndefined();
    expect(accepted.mock.calls[1][0].agentSlug).toBe('reviewer');
    expect(accepted.mock.calls[1][0].agentConnectionId).toBe('claude');
  });

  test('announces equivalent Agent and engine identity once', () => {
    const equivalent = { ...claude, name: 'Claude Code' };
    renderDialog('codex', undefined, [codex, equivalent]);
    const radio = screen.getByRole('radio', { name: 'Claude Code' });
    expect(radio).toBeTruthy();
  });

  test('keeps a distinct Agent and engine identity in the radio name', () => {
    renderDialog('claude');
    expect(
      screen.getByRole('radio', { name: /Codex reviewer.*Codex/ }),
    ).toBeTruthy();
  });

  test('a turn in flight disables the engine switch and names the reason', () => {
    const profile: AgentData = {
      slug: agentId('station'),
      name: 'Station',
      available: true,
      execution: { agentConnectionId: engineConnectionId('claude') },
    };
    const binding: AgentData = {
      slug: agentId('codex-proxy'),
      name: 'Codex proxy',
      engineDisplayName: 'Codex (proxy)',
      executionDefault: true,
      execution: { agentConnectionId: engineConnectionId('codex') },
    };
    const session: ChatSession = {
      id: 'chat-busy',
      agentSlug: profile.slug,
      agentName: profile.name,
      conversationId: 'conversation-busy',
      currentSessionId: 'session-a',
      // The composer's own unacknowledged send: a turn is in flight.
      status: 'sending',
      messages: [],
      input: '',
      inputHistory: [],
      attachments: [],
      queuedMessages: [],
      title: 'Busy',
      source: 'manual',
      createdAt: 1,
      updatedAt: 1,
    };
    // Mirrors `ConversationBoundaryDialogs`: the hook's reason is the
    // dialog's `blockedReason` for the active conversation.
    function Composer() {
      const dialogs = useConversationBoundaryDialogs({
        apiBase: 'http://station.test',
        activeSession: session,
        allSessions: [session],
      });
      return (
        <>
          <button
            type="button"
            onClick={() =>
              dialogs.openExecutionHandoff({
                id: 'gpt-5',
                name: 'GPT-5',
                executionAgentId: binding.slug,
              })
            }
          >
            Choose Codex engine
          </button>
          {dialogs.handoffSource && (
            <ConversationHandoffDialog
              apiBase="http://station.test"
              conversationId={session.conversationId!}
              sessionId={session.id}
              currentAgentId={profile.slug}
              executionPreset={dialogs.handoffSource.executionPreset}
              agents={[profile, binding]}
              projects={[]}
              initialMessage="What can you do?"
              attachments={[]}
              blockedReason={dialogs.handoffDisabledReason}
              onAccepted={() => {}}
              onDispatchStarted={() => {}}
              onDefiniteFailure={() => {}}
              onClose={() => {}}
            />
          )}
        </>
      );
    }
    render(<Composer />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Choose Codex engine' }),
    );
    const submit = screen.getByRole('button', {
      name: 'Switch to Codex (proxy)',
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    const reason = screen.getByRole('status');
    expect(reason.textContent).toBe('Wait for the current turn to finish.');
    expect(submit.getAttribute('aria-describedby')).toBe(reason.id);
    fireEvent.click(submit);
    expect(fenceConversationHandoff).not.toHaveBeenCalled();
    expect(handoffExecutionMessage).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  test('pending attachments disable the engine switch before dispatch', () => {
    render(
      <ConversationHandoffDialog
        apiBase="http://station.test"
        conversationId="conversation-a"
        sessionId="session-a"
        currentAgentId="claude"
        executionPreset={{ executionAgentId: 'codex', modelId: 'gpt-5' }}
        agents={[claude, codex] as never}
        projects={[]}
        initialMessage="follow up"
        attachments={[{ name: 'a.png' }] as never}
        onAccepted={() => {}}
        onDispatchStarted={() => {}}
        onDefiniteFailure={() => {}}
        onClose={() => {}}
      />,
    );
    const submit = screen.getByRole('button', {
      name: 'Switch to Codex',
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(
      'Send or remove attachments before switching engines.',
    );
    expect(
      screen.getByText('Keep the Claude agent and run this chat on Codex.'),
    ).toBeTruthy();
  });

  describe('a restored uncertain engine change', () => {
    function EngineDialog() {
      return (
        <ConversationHandoffDialog
          apiBase="http://station.test"
          conversationId="conversation-restore"
          sessionId="session-a"
          currentAgentId="claude"
          executionPreset={{ executionAgentId: 'codex', modelId: 'gpt-5' }}
          agents={[claude, codex] as never}
          projects={[]}
          initialMessage="follow up"
          attachments={[]}
          onAccepted={() => {}}
          onDispatchStarted={() => {}}
          onDefiniteFailure={() => {}}
          onClose={() => {}}
        />
      );
    }
    async function loseFirstResponse() {
      handoffExecutionMessage.mockRejectedValueOnce(
        new TypeError('response lost'),
      );
      const first = render(<EngineDialog />);
      fireEvent.click(screen.getByRole('button', { name: 'Switch to Codex' }));
      await waitFor(() => screen.getByRole('button', { name: 'Retry safely' }));
      first.unmount();
      return handoffExecutionMessage.mock.calls[0][2];
    }
    function catalogNow(models: Array<Record<string, unknown>>) {
      useNewChatSelectionModel.mockReturnValue({
        ...currentSelection(),
        stillAnsweringFor: () => [],
        modelsForAgent: () => models,
      });
    }

    test('still retries when the catalog now marks its model unavailable', async () => {
      const firstRequest = await loseFirstResponse();
      catalogNow([
        { id: 'gpt-5', name: 'GPT-5', available: false },
        { id: 'gpt-6', name: 'GPT-6' },
      ]);
      render(<EngineDialog />);
      const retry = screen.getByRole('button', {
        name: 'Retry safely',
      }) as HTMLButtonElement;
      expect(retry.disabled).toBe(false);
      // Queued only once the retry is known to be live, so a failure above
      // leaves no unconsumed response for the next test.
      handoffExecutionMessage.mockResolvedValueOnce(receipt());
      fireEvent.click(retry);
      await waitFor(() =>
        expect(handoffExecutionMessage).toHaveBeenCalledTimes(2),
      );
      expect(handoffExecutionMessage.mock.calls[1][2]).toEqual(firstRequest);
    });

    test('says why when its model is gone from the catalog', async () => {
      await loseFirstResponse();
      catalogNow([{ id: 'gpt-6', name: 'GPT-6' }]);
      render(<EngineDialog />);
      const retry = screen.getByRole('button', {
        name: 'Retry safely',
      }) as HTMLButtonElement;
      expect(retry.disabled).toBe(true);
      const reason = screen.getByRole('status');
      expect(reason.textContent).toBe(
        'This request’s agent, engine or model isn’t available here. Restore that setup to retry.',
      );
      expect(retry.getAttribute('aria-describedby')).toBe(reason.id);
      expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
    });
  });

  test('the engine Model list offers only models this client can start', async () => {
    useNewChatSelectionModel.mockReturnValue({
      ...currentSelection(),
      stillAnsweringFor: () => [],
      modelsForAgent: () => [
        { id: 'gpt-5', name: 'GPT-5' },
        { id: 'gpt-locked', name: 'GPT locked', available: false },
      ],
    });
    render(
      <ConversationHandoffDialog
        apiBase="http://station.test"
        conversationId="conversation-a"
        sessionId="session-a"
        currentAgentId="claude"
        executionPreset={{ executionAgentId: 'codex', modelId: 'gpt-5' }}
        agents={[claude, codex] as never}
        projects={[]}
        initialMessage="follow up"
        attachments={[]}
        onAccepted={() => {}}
        onDispatchStarted={() => {}}
        onDefiniteFailure={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Model / }));
    const models = within(
      await screen.findByRole('region', { name: /^Models$/ }),
    );
    expect(models.getByRole('button', { name: /^GPT-5/ })).toBeTruthy();
    expect(models.queryByRole('button', { name: /^GPT locked/ })).toBeNull();
  });

  test('handoff uses the shared model picker and sends its runtime settings', async () => {
    useNewChatSelectionModel.mockReturnValue({
      ...currentSelection(),
      stillAnsweringFor: () => [],
      modelsForAgent: () => [
        {
          id: 'gpt-5',
          name: 'GPT-5',
          capabilities: {
            supportsEffort: true,
            supportedEffortLevels: ['low', 'high'],
          },
        },
      ],
    });
    handoffExecutionMessage
      .mockRejectedValueOnce(new TypeError('response lost'))
      .mockResolvedValueOnce(receipt());
    const first = renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Model / }));
    fireEvent.click(await screen.findByRole('radio', { name: 'High' }));
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Agent & model' }), {
      key: 'Escape',
    });
    fireEvent.click(
      screen.getByRole('button', { name: /Continue with Codex reviewer/ }),
    );
    await waitFor(() => expect(handoffExecutionMessage).toHaveBeenCalledOnce());
    expect(handoffExecutionMessage.mock.calls[0][2].target.model).toEqual({
      override: 'gpt-5',
      options: { effort: 'high' },
    });
    await screen.findByRole('button', { name: 'Retry safely' });
    const retainedRequest = handoffExecutionMessage.mock.calls[0][2];
    first.unmount();
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Retry safely' }));
    await waitFor(() =>
      expect(handoffExecutionMessage).toHaveBeenCalledTimes(2),
    );
    expect(handoffExecutionMessage.mock.calls[1][2]).toEqual(retainedRequest);
  });

  test('with no draft, Continue sends the catch-up turn through the same handoff', async () => {
    handoffExecutionMessage.mockResolvedValueOnce(receipt());
    const { onAccepted, onDispatchStarted } = renderDialog(
      'claude',
      undefined,
      undefined,
      undefined,
      { initialMessage: '   ' },
    );
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    expect(screen.getByText('Starts with a short catch-up turn.')).toBeTruthy();
    const submit = screen.getByRole('button', {
      name: 'Continue with Codex reviewer',
    }) as HTMLButtonElement;
    // Nothing to type: the action is ready as soon as a target is chosen.
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(onAccepted).toHaveBeenCalledOnce());
    const input = handoffExecutionMessage.mock.calls[0][2];
    expect(input.message).toBe(HANDOFF_CATCH_UP_MESSAGE);
    expect(input.idempotencyKey).toEqual(expect.any(String));
    expect(onDispatchStarted).toHaveBeenCalledWith(
      expect.objectContaining({ message: HANDOFF_CATCH_UP_MESSAGE }),
    );
    expect(onAccepted.mock.calls[0][0].message).toBe(HANDOFF_CATCH_UP_MESSAGE);
  });

  test.each(['follow up', ''])(
    'returns a refused change with the requested fork target and draft %j',
    async (initialMessage) => {
      const refused = Object.assign(new Error('Start not confirmed'), {
        status: 409,
        stationEnvelope: true,
        code: 'conversation_start_unconfirmed',
      });
      handoffExecutionMessage.mockRejectedValueOnce(refused);
      const { onDefiniteFailure } = renderDialog(
        undefined,
        undefined,
        undefined,
        undefined,
        { initialMessage },
      );
      fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
      fireEvent.click(
        screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
      );
      await waitFor(() =>
        expect(onDefiniteFailure).toHaveBeenCalledWith(
          expect.any(String),
          refused,
          codex.slug,
          Boolean(initialMessage),
        ),
      );
    },
  );

  test('cancel is read-only and unavailable Agents are absent', () => {
    const { onClose } = renderDialog();
    expect(screen.queryByText('Offline Agent')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel agent handoff' }),
    );
    expect(onClose).toHaveBeenCalledOnce();
    expect(handoffExecutionMessage).not.toHaveBeenCalled();
  });

  test.each([
    ['claude', 'Codex reviewer'],
    ['codex', 'Claude'],
  ])(
    'hands %s to the other ready Agent inside the immutable Environment',
    async (current, targetName) => {
      const target = current === 'claude' ? codex : claude;
      handoffExecutionMessage.mockResolvedValueOnce(receipt(target));
      const { onAccepted } = renderDialog(current);
      fireEvent.click(
        screen.getByRole('radio', { name: new RegExp(targetName) }),
      );
      fireEvent.click(
        screen.getByRole('button', { name: `Continue with ${targetName}` }),
      );

      await waitFor(() => expect(onAccepted).toHaveBeenCalledOnce());
      const [, conversationId, input] = handoffExecutionMessage.mock.calls[0];
      expect(conversationId).toBe('conversation-a');
      expect(input.target).toMatchObject({
        environment: { kind: 'current' },
        workspace: { kind: 'project', projectSlug: 'project-a' },
        agent: target.slug,
        model: { override: 'gpt-5' },
      });
      expect(input.message).toBe('follow up');
    },
  );

  test('response loss stays indeterminate and retries with the same idempotency key', async () => {
    handoffExecutionMessage
      .mockRejectedValueOnce(new TypeError('response lost'))
      .mockResolvedValueOnce(receipt());
    const { onAccepted } = renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        "Station didn't confirm the switch",
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry safely' }));

    await waitFor(() => expect(onAccepted).toHaveBeenCalledOnce());
    expect(handoffExecutionMessage.mock.calls[0][2].clientTurnId).toMatch(
      /^handoff:/,
    );
    expect(handoffExecutionMessage).toHaveBeenCalledTimes(2);
    expect(handoffExecutionMessage.mock.calls[0][2].idempotencyKey).toBe(
      handoffExecutionMessage.mock.calls[1][2].idempotencyKey,
    );
  });

  test('always targets current on a production-shaped Environment id', async () => {
    handoffExecutionMessage.mockResolvedValueOnce(receipt());
    renderDialog(
      'claude',
      'http://station.test',
      [claude, codex, unavailable],
      '019d2f07-7a81-7d8f-a8fd-d083b27f84f5',
    );
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );

    await waitFor(() => expect(handoffExecutionMessage).toHaveBeenCalledOnce());
    expect(handoffExecutionMessage.mock.calls[0][2].target.environment).toEqual(
      {
        kind: 'current',
      },
    );
  });

  test('reload restores the exact pending effect and observes only its current marker', async () => {
    handoffExecutionMessage.mockRejectedValueOnce(
      new TypeError('response lost'),
    );
    const first = renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        "Station didn't confirm the switch",
      ),
    );
    const key = handoffExecutionMessage.mock.calls[0][2].idempotencyKey;
    first.unmount();

    getConversationHandoffStatus.mockResolvedValueOnce(acceptedStatus());
    const restored = renderDialog();
    expect(
      (
        screen.getByRole('radio', {
          name: /Codex reviewer/,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    // The same draft is still in the composer: it is the retried request.
    expect(screen.getByText('Retries the earlier request.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(restored.onAccepted).toHaveBeenCalledOnce());
    expect(getConversationHandoffStatus.mock.calls[0][2]).toBe(key);
  });

  test('pending recovery is isolated by Station origin', async () => {
    handoffExecutionMessage.mockRejectedValueOnce(
      new TypeError('response lost'),
    );
    const first = renderDialog('claude', 'http://nightly.station.test');
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        "Station didn't confirm the switch",
      ),
    );
    first.unmount();

    renderDialog('claude', 'http://stable.station.test');
    expect(
      (
        screen.getByRole('radio', {
          name: /Codex reviewer/,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(false);
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
  });

  test('browser cleanup refusal cannot overturn an accepted server receipt', async () => {
    handoffExecutionMessage.mockResolvedValueOnce(receipt());
    const remove = vi
      .spyOn(Storage.prototype, 'removeItem')
      .mockImplementationOnce(() => {
        throw new DOMException('denied');
      });
    const { onAccepted } = renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );

    await waitFor(() => expect(onAccepted).toHaveBeenCalledOnce());
    remove.mockRestore();
  });

  test('a coded numeric 409 without a receipt stays indeterminate', async () => {
    handoffExecutionMessage.mockRejectedValueOnce(
      Object.assign(new Error('marker missing'), {
        status: 409,
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
      }),
    );
    const { onDefiniteFailure } = renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        "Station didn't confirm the switch",
      ),
    );
    expect(onDefiniteFailure).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Retry safely' })).toBeTruthy();
  });

  test('blocks before dispatch when the durable outbound authority owns a row', async () => {
    fenceConversationHandoff.mockImplementationOnce(
      async () => ({ status: 'blocked', count: 1 }) as never,
    );
    const { onDispatchStarted } = renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'queued messages before',
      ),
    );
    expect(handoffExecutionMessage).not.toHaveBeenCalled();
    expect(onDispatchStarted).not.toHaveBeenCalled();
  });

  test('restored deleted target can be closed safely or observed by exact retry', async () => {
    handoffExecutionMessage.mockRejectedValueOnce(
      new TypeError('response lost'),
    );
    const first = renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await waitFor(() => screen.getByRole('button', { name: 'Retry safely' }));
    first.unmount();

    getConversationHandoffStatus.mockResolvedValueOnce(acceptedStatus());
    const restored = renderDialog('claude', 'http://station.test', [
      claude,
    ] as (typeof claude)[]);
    expect(
      (
        screen.getByRole('button', {
          name: 'Cancel agent handoff',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(screen.getByRole('status').textContent).toContain(
      'isn’t available here',
    );
    window.dispatchEvent(new Event('online'));

    await waitFor(() => expect(restored.onAccepted).toHaveBeenCalledOnce());
    expect(restored.onAccepted.mock.calls[0][0].target).toBeUndefined();
    expect(restored.onAccepted.mock.calls[0][0].targetId).toBe('codex');
  });

  // #2708 A-3a: the handoff route validates its body; a refusal as the REAL
  // execution fetcher throws it reads as the server's reason.
  test('a validation refusal from the real fetcher shows its reason', async () => {
    const actual = await vi.importActual<
      typeof import('@kontourai/station-sdk/client')
    >('@kontourai/station-sdk/client');
    const refusal = await realValidationRefusal(
      () =>
        actual.handoffExecutionMessage('http://station.test', 'c1', {
          idempotencyKey: 'k1',
        } as never),
      'Write a message to hand off.',
      'message',
    );
    handoffExecutionMessage.mockRejectedValueOnce(refusal);
    const { onDefiniteFailure } = renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'Write a message to hand off.',
      ),
    );
    expect(onDefiniteFailure).toHaveBeenCalledOnce();
  });

  // #2708 A-3a review: a proxy's page keeps its status on the error, but it
  // is not Station's answer — the handoff stays indeterminate and retained.
  test.each([403, 502])(
    'a proxy HTML %i from the real fetcher stays indeterminate',
    async (status) => {
      const actual = await vi.importActual<
        typeof import('@kontourai/station-sdk/client')
      >('@kontourai/station-sdk/client');
      const previous = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response('<html>Bad gateway</html>', { status })) as typeof fetch;
      let failure: unknown;
      try {
        failure = await actual
          .handoffExecutionMessage('http://station.test', 'c1', {
            idempotencyKey: 'k1',
          } as never)
          .catch((caught: unknown) => caught);
      } finally {
        globalThis.fetch = previous;
      }
      expect(failure).toMatchObject({ status, stationEnvelope: false });
      handoffExecutionMessage.mockRejectedValueOnce(failure);
      const { onDefiniteFailure } = renderDialog();
      fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
      fireEvent.click(
        screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
      );

      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toContain(
          "Station didn't confirm the switch",
        ),
      );
      expect(onDefiniteFailure).not.toHaveBeenCalled();
    },
  );

  test('a failed provider turn still applies the Agent switch once and clears pending retry', async () => {
    handoffExecutionMessage.mockRejectedValueOnce(
      new TypeError('response lost'),
    );
    const view = renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await waitFor(() => screen.getByRole('button', { name: 'Retry safely' }));
    getConversationHandoffStatus.mockResolvedValueOnce({
      ...acceptedStatus(),
      status: 'failed',
      providerTurnId: 'failed-provider-turn',
    });

    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(view.onAccepted).toHaveBeenCalledOnce());
    expect(view.onAccepted.mock.calls[0][0].receipt.currentSessionId).toBe(
      'session-b',
    );
    expect(
      sessionStorage.getItem(
        'station.conversation-handoff.pending.v1:http%3A%2F%2Fstation.test:conversation-a',
      ),
    ).toBeNull();
  });

  test.each([
    ['failed', 'The switch failed. Your message is kept, so you can retry.'],
    [
      'indeterminate',
      "Station couldn't confirm whether the switch ran. Check status before retrying.",
    ],
    [
      'reserved',
      "The switch started but the new agent hasn't replied. Restore its setup, then retry.",
    ],
  ] as const)(
    'an observed %s switch says what it means, not its status name',
    async (status, feedback) => {
      handoffExecutionMessage.mockRejectedValueOnce(
        new TypeError('response lost'),
      );
      const view = renderDialog();
      fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
      fireEvent.click(
        screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
      );
      await waitFor(() => screen.getByRole('button', { name: 'Retry safely' }));
      getConversationHandoffStatus.mockResolvedValueOnce({
        ...acceptedStatus(),
        status,
      });

      window.dispatchEvent(new Event('online'));
      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toBe(feedback),
      );
      expect(view.onAccepted).not.toHaveBeenCalled();
    },
  );
});

test('every handoff status has its own plain sentence', () => {
  const statuses = [
    'reserved',
    'accepted',
    'completed',
    'failed',
    'indeterminate',
  ] as const;
  for (const status of statuses) {
    // Never the raw union member as a word ("The switch is indeterminate").
    expect(handoffStatusFeedback(status)).not.toMatch(
      new RegExp(`is ${status}`),
    );
    expect(handoffStatusFeedback(status)).toMatch(/^[A-Z].*\.$/);
  }
  expect(handoffStatusFeedback('failed')).toBe(
    'The switch failed. Your message is kept, so you can retry.',
  );
  expect(handoffStatusFeedback('indeterminate')).toBe(
    "Station couldn't confirm whether the switch ran. Check status before retrying.",
  );
});

/** The refusal the REAL SDK fetcher throws for a validation 400 (#2708). */
async function realValidationRefusal(
  call: () => Promise<unknown>,
  reason: string,
  field: string,
): Promise<unknown> {
  const previous = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        success: false,
        error: 'Validation failed',
        details: { formErrors: [], fieldErrors: { [field]: [reason] } },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    )) as typeof fetch;
  try {
    return await call().catch((caught: unknown) => caught);
  } finally {
    globalThis.fetch = previous;
  }
}

describe('handoff review fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handoffExecutionMessage.mockReset();
    getConversationHandoffStatus.mockReset();
    sessionStorage.clear();
    useNewChatSelectionModel.mockReturnValue({
      agentConnections: connections,
      selectedProjectConfig: { agents: ['claude', 'codex', 'offline'] },
      stillAnsweringFor: () => [],
      modelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
      executionModelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
      defaultEffectiveModelForAgent: () => ({
        id: 'gpt-5',
        source: 'agent default',
      }),
    });
  });

  test('Continue sends the prepared draft (quotes composed), and its quotes are reported as sent', async () => {
    handoffExecutionMessage.mockResolvedValueOnce(receipt());
    const quotes = [{ excerpt: 'q' }] as never[];
    const prepareDraft = vi.fn(async () => ({
      text: '> q\n\nfollow up',
      draft: 'follow up',
      quotes,
    }));
    const { onAccepted } = renderDialog(
      'claude',
      undefined,
      undefined,
      undefined,
      { prepareDraft },
    );
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await waitFor(() => expect(onAccepted).toHaveBeenCalledOnce());
    expect(handoffExecutionMessage.mock.calls[0][2].message).toBe(
      '> q\n\nfollow up',
    );
    expect(onAccepted.mock.calls[0][0]).toMatchObject({
      clearsComposer: true,
      sentQuotes: quotes,
    });
  });

  test('a quote-only composer is a draft, not the catch-up turn', async () => {
    handoffExecutionMessage.mockResolvedValueOnce(receipt());
    renderDialog('claude', undefined, undefined, undefined, {
      initialMessage: '',
      draftQuotes: [{ excerpt: 'only the quote' }] as never[],
      prepareDraft: async () => ({
        text: '> only the quote',
        draft: '',
        quotes: [],
      }),
    });
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    expect(
      screen.getByText('Your draft is sent as the first message.'),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await waitFor(() => expect(handoffExecutionMessage).toHaveBeenCalled());
    expect(handoffExecutionMessage.mock.calls[0][2].message).toBe(
      '> only the quote',
    );
  });

  test('a preparation refusal sends nothing', async () => {
    const { onDispatchStarted } = renderDialog(
      'claude',
      undefined,
      undefined,
      undefined,
      { prepareDraft: async () => null },
    );
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handoffExecutionMessage).not.toHaveBeenCalled();
    expect(onDispatchStarted).not.toHaveBeenCalled();
  });

  test('the catch-up text is shown, exactly, before it is sent', () => {
    renderDialog('claude', undefined, undefined, undefined, {
      initialMessage: '',
    });
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(HANDOFF_CATCH_UP_MESSAGE)).toBeTruthy();
  });

  test('a retried earlier request keeps a newer draft in the composer and says so', async () => {
    handoffExecutionMessage.mockRejectedValueOnce(
      new TypeError('response lost'),
    );
    const first = renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await waitFor(() => screen.getByRole('button', { name: 'Retry safely' }));
    first.unmount();

    getConversationHandoffStatus.mockResolvedValueOnce(acceptedStatus());
    const restored = renderDialog('claude', undefined, undefined, undefined, {
      initialMessage: 'A newer draft',
    });
    expect(
      screen.getByText(
        'Retries the earlier request. Your new draft stays in the composer.',
      ),
    ).toBeTruthy();
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(restored.onAccepted).toHaveBeenCalledOnce());
    expect(restored.onAccepted.mock.calls[0][0]).toMatchObject({
      message: 'follow up',
      clearsComposer: false,
    });
  });
});

describe('handoff delta-review fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handoffExecutionMessage.mockReset();
    getConversationHandoffStatus.mockReset();
    sessionStorage.clear();
    useNewChatSelectionModel.mockReturnValue({
      agentConnections: connections,
      selectedProjectConfig: { agents: ['claude', 'codex', 'offline'] },
      stillAnsweringFor: () => [],
      modelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
      executionModelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
      defaultEffectiveModelForAgent: () => ({
        id: 'gpt-5',
        source: 'agent default',
      }),
    });
  });

  test('after a reload, the same quoted draft is the retried request, and acceptance clears it', async () => {
    const quote = {
      version: 1,
      origin: 'http://station.test',
      sessionId: 's',
      turnId: 't',
      messageId: 'm',
      revision: 'a'.repeat(64),
      excerpt: 'q',
    } as never;
    handoffExecutionMessage.mockRejectedValueOnce(
      new TypeError('response lost'),
    );
    const first = renderDialog('claude', undefined, undefined, undefined, {
      draftQuotes: [quote],
      prepareDraft: async () => ({
        text: '> q\n\nfollow up',
        draft: 'follow up',
        quotes: [quote],
      }),
    });
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await waitFor(() => screen.getByRole('button', { name: 'Retry safely' }));
    first.unmount();

    getConversationHandoffStatus.mockResolvedValueOnce(acceptedStatus());
    const restored = renderDialog('claude', undefined, undefined, undefined, {
      draftQuotes: [quote],
    });
    expect(screen.getByText('Retries the earlier request.')).toBeTruthy();
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(restored.onAccepted).toHaveBeenCalledOnce());
    expect(restored.onAccepted.mock.calls[0][0]).toMatchObject({
      clearsComposer: true,
      sentQuotes: [quote],
    });
  });
});

describe('handoff third-round fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handoffExecutionMessage.mockReset();
    getConversationHandoffStatus.mockReset();
    sessionStorage.clear();
    useNewChatSelectionModel.mockReturnValue({
      agentConnections: connections,
      selectedProjectConfig: { agents: ['claude', 'codex', 'offline'] },
      stillAnsweringFor: () => [],
      modelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
      executionModelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
      defaultEffectiveModelForAgent: () => ({
        id: 'gpt-5',
        source: 'agent default',
      }),
    });
  });

  test('a retained request with a damaged quote keeps no quotes', async () => {
    sessionStorage.setItem(
      'station.conversation-handoff.pending.v1:http%3A%2F%2Fstation.test:conversation-a',
      JSON.stringify({
        idempotencyKey: 'k',
        targetId: 'codex',
        message: 'm',
        draft: 'm',
        quotes: [{ bogus: true }],
      }),
    );
    getConversationHandoffStatus.mockResolvedValueOnce(acceptedStatus());
    const view = renderDialog();
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(view.onAccepted).toHaveBeenCalledOnce());
    expect(view.onAccepted.mock.calls[0][0].sentQuotes).toEqual([]);
  });
});

test('a request already made is not blocked by its own turn: Retry safely stays available', async () => {
  vi.clearAllMocks();
  handoffExecutionMessage.mockReset();
  sessionStorage.clear();
  useNewChatSelectionModel.mockReturnValue({
    agentConnections: connections,
    selectedProjectConfig: { agents: ['claude', 'codex', 'offline'] },
    stillAnsweringFor: () => [],
    modelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
    defaultEffectiveModelForAgent: () => ({ id: 'gpt-5' }),
  });
  handoffExecutionMessage
    .mockRejectedValueOnce(new TypeError('response lost'))
    .mockResolvedValueOnce(receipt());
  const first = renderDialog();
  fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
  );
  await waitFor(() => screen.getByRole('button', { name: 'Retry safely' }));
  first.unmount();
  // The dispatch marked the chat as busy with this very request's turn.
  const key = handoffExecutionMessage.mock.calls[0][2].idempotencyKey;
  const view = renderDialog('claude', undefined, undefined, undefined, {
    blockedReason: 'Wait for the current turn to finish.',
    busyTurnId: `handoff:${key}`,
  });
  const retry = screen.getByRole('button', {
    name: 'Retry safely',
  }) as HTMLButtonElement;
  expect(retry.disabled).toBe(false);
  expect(screen.queryByText('Wait for the current turn to finish.')).toBeNull();
  fireEvent.click(retry);
  await waitFor(() => expect(view.onAccepted).toHaveBeenCalledOnce());
  expect(handoffExecutionMessage.mock.calls[1][2].idempotencyKey).toBe(
    handoffExecutionMessage.mock.calls[0][2].idempotencyKey,
  );
});

test('a send the queue fence refused was never made: the busy guard applies to it again', async () => {
  vi.clearAllMocks();
  handoffExecutionMessage.mockReset();
  sessionStorage.clear();
  useNewChatSelectionModel.mockReturnValue({
    agentConnections: connections,
    selectedProjectConfig: { agents: ['claude', 'codex', 'offline'] },
    stillAnsweringFor: () => [],
    modelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
    defaultEffectiveModelForAgent: () => ({ id: 'gpt-5' }),
  });
  fenceConversationHandoff.mockImplementationOnce(
    async () => ({ status: 'blocked' }) as never,
  );
  const props = {
    apiBase: 'http://station.test',
    conversationId: 'conversation-a',
    sessionId: 'session-a',
    currentAgentId: 'claude',
    projectSlug: 'project-a',
    agents: [claude, codex, unavailable] as never,
    projects: [{ slug: 'project-a', name: 'Project A' }] as never,
    initialMessage: 'follow up',
    attachments: [],
    onAccepted: vi.fn(),
    onDispatchStarted: vi.fn(),
    onDefiniteFailure: vi.fn(),
    onClose: vi.fn(),
  };
  const view = render(<ConversationHandoffDialog {...props} />);
  fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
  );
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain('queued messages'),
  );
  expect(props.onDispatchStarted).not.toHaveBeenCalled();
  // The chat then reads busy (a turn of its own started): nothing new goes.
  view.rerender(
    <ConversationHandoffDialog
      {...props}
      blockedReason="Wait for the current turn to finish."
    />,
  );
  const submit = screen.getByRole('button', {
    name: 'Continue with Codex reviewer',
  }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  expect(screen.getByRole('status').textContent).toBe(
    'Wait for the current turn to finish.',
  );
  fireEvent.click(submit);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(handoffExecutionMessage).not.toHaveBeenCalled();
});

test('after the queue fence refuses a send, the next Continue sends the current draft under no stale request', async () => {
  vi.clearAllMocks();
  handoffExecutionMessage.mockReset();
  handoffExecutionMessage.mockResolvedValueOnce(receipt());
  sessionStorage.clear();
  useNewChatSelectionModel.mockReturnValue({
    agentConnections: connections,
    selectedProjectConfig: { agents: ['claude', 'codex', 'offline'] },
    stillAnsweringFor: () => [],
    modelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
    defaultEffectiveModelForAgent: () => ({ id: 'gpt-5' }),
  });
  fenceConversationHandoff.mockImplementationOnce(
    async () => ({ status: 'blocked' }) as never,
  );
  const props = {
    apiBase: 'http://station.test',
    conversationId: 'conversation-a',
    sessionId: 'session-a',
    currentAgentId: 'claude',
    projectSlug: 'project-a',
    agents: [claude, codex, unavailable] as never,
    projects: [{ slug: 'project-a', name: 'Project A' }] as never,
    initialMessage: 'old draft',
    attachments: [],
    onAccepted: vi.fn(),
    onDispatchStarted: vi.fn(),
    onDefiniteFailure: vi.fn(),
    onClose: vi.fn(),
  };
  const view = render(<ConversationHandoffDialog {...props} />);
  fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
  );
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain('queued messages'),
  );
  // The person sends the queued message, then rewrites the draft.
  view.rerender(
    <ConversationHandoffDialog {...props} initialMessage="new draft" />,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
  );
  await waitFor(() => expect(props.onAccepted).toHaveBeenCalledOnce());
  expect(handoffExecutionMessage.mock.calls[0][2].message).toBe('new draft');
});

describe('handoff polish-round fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handoffExecutionMessage.mockReset();
    getConversationHandoffStatus.mockReset();
    sessionStorage.clear();
    useNewChatSelectionModel.mockReturnValue({
      agentConnections: connections,
      selectedProjectConfig: { agents: ['claude', 'codex', 'offline'] },
      stillAnsweringFor: () => [],
      modelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
      defaultEffectiveModelForAgent: () => ({ id: 'gpt-5' }),
    });
  });

  async function leaveUncertain(extra = {}) {
    handoffExecutionMessage.mockRejectedValueOnce(
      new TypeError('response lost'),
    );
    const view = renderDialog('claude', undefined, undefined, undefined, extra);
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await waitFor(() => screen.getByRole('button', { name: 'Retry safely' }));
    return view;
  }

  test('a chat busy with another turn keeps an earlier request from being retried', async () => {
    const first = await leaveUncertain();
    first.unmount();
    renderDialog('claude', undefined, undefined, undefined, {
      blockedReason: 'Wait for the current turn to finish.',
      busyTurnId: 'some-other-turn',
    });
    expect(
      (
        screen.getByRole('button', {
          name: 'Retry safely',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(
      'Wait for the current turn to finish.',
    );
  });

  test('attachments in the composer do not block retrying or checking an earlier request', async () => {
    const first = await leaveUncertain();
    first.unmount();
    renderDialog('claude', undefined, undefined, undefined, {
      attachments: [{ name: 'a.png' }] as never,
    });
    expect(
      (
        screen.getByRole('button', {
          name: 'Retry safely',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
    expect(screen.queryByText(/remove attachments/)).toBeNull();
  });

  test('while the draft is prepared the request shows as going, and a refusal says why', async () => {
    let refuse: (value: { refused: string }) => void = () => {};
    renderDialog('claude', undefined, undefined, undefined, {
      prepareDraft: () =>
        new Promise((resolve) => {
          refuse = resolve;
        }),
    });
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    expect(screen.getByRole('button', { name: 'Continuing…' })).toBeTruthy();
    refuse({ refused: 'A file mention is damaged.' });
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'A file mention is damaged.',
      ),
    );
    expect(handoffExecutionMessage).not.toHaveBeenCalled();
  });

  test('after an uncertain request in the same open, the note and Details describe that request', async () => {
    await leaveUncertain({
      prepareDraft: async () => ({
        text: '> q\n\nfollow up',
        draft: 'follow up',
        quotes: [],
      }),
    });
    expect(screen.getByText('Retries the earlier request.')).toBeTruthy();
    expect(
      screen.queryByText('Your draft is sent as the first message.'),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/> q\s+follow up/)).toBeTruthy();
  });

  test('a refusal because the agent is busy reads as what to do', async () => {
    handoffExecutionMessage.mockRejectedValueOnce(
      Object.assign(new Error('An Agent/engine handoff requires ...'), {
        status: 409,
        code: CONVERSATION_HANDOFF_PREDECESSOR_BUSY_CODE,
      }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
    );
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'This agent is still working. Wait for it to finish, then try again.',
      ),
    );
  });

  test('an engine switch asks for a catch-up without saying the conversation was taken over', async () => {
    handoffExecutionMessage.mockResolvedValueOnce(receipt());
    renderDialog('claude', undefined, undefined, undefined, {
      initialMessage: '',
      executionPreset: { executionAgentId: 'codex', modelId: 'gpt-5' },
    });
    expect(screen.getByRole('dialog', { name: 'Switch engine' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Switch to / }));
    await waitFor(() => expect(handoffExecutionMessage).toHaveBeenCalled());
    expect(handoffExecutionMessage.mock.calls[0][2].message).toBe(
      ENGINE_SWITCH_CATCH_UP_MESSAGE,
    );
    expect(ENGINE_SWITCH_CATCH_UP_MESSAGE).not.toMatch(/taking over/);
  });

  test('the plain-language Details cover exactly the contract’s carried and reset fields', () => {
    // These sentences summarize these lists; a change to either list must
    // revisit HANDOFF_KEEPS_SUMMARY / HANDOFF_STARTS_FRESH_SUMMARY.
    expect([...CONVERSATION_HANDOFF_CARRIED_FIELDS]).toEqual([
      'authorizedTranscript',
      'ownerTenantWorkspace',
      'targetAgentModel',
    ]);
    expect([...CONVERSATION_HANDOFF_RESET_FIELDS]).toEqual([
      'providerNativeCursor',
      'toolState',
      'sessionApprovals',
      'mcpAndEngineConfiguration',
      'activeTurnsAndInterrupts',
      'queuedRequests',
      'sessionLocalGrants',
      'taskWorkflowReferences',
    ]);
    renderDialog();
    expect(screen.getByRole('dialog', { name: 'Switch agent' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(HANDOFF_KEEPS_SUMMARY)).toBeTruthy();
    expect(screen.getByText(HANDOFF_STARTS_FRESH_SUMMARY)).toBeTruthy();
    expect(screen.queryByText(/Provider-native cursor/)).toBeNull();
  });
});

test('a draft preparation that throws leaves the dialog closable with a reason, and sends nothing', async () => {
  vi.clearAllMocks();
  handoffExecutionMessage.mockReset();
  sessionStorage.clear();
  useNewChatSelectionModel.mockReturnValue({
    agentConnections: connections,
    selectedProjectConfig: { agents: ['claude', 'codex', 'offline'] },
    stillAnsweringFor: () => [],
    modelsForAgent: () => [{ id: 'gpt-5', name: 'GPT-5' }],
    defaultEffectiveModelForAgent: () => ({ id: 'gpt-5' }),
  });
  const { onClose } = renderDialog('claude', undefined, undefined, undefined, {
    prepareDraft: async () => {
      throw new TypeError('Failed to fetch dynamically imported module');
    },
  });
  fireEvent.click(screen.getByRole('radio', { name: /Codex reviewer/ }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Continue with Codex reviewer' }),
  );
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain(
      "Your draft couldn't be prepared",
    ),
  );
  expect(handoffExecutionMessage).not.toHaveBeenCalled();
  const close = screen.getByRole('button', {
    name: 'Cancel agent handoff',
  }) as HTMLButtonElement;
  expect(close.disabled).toBe(false);
  fireEvent.click(close);
  expect(onClose).toHaveBeenCalledOnce();
});
