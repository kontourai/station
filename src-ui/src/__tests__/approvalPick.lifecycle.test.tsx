/**
 * @vitest-environment jsdom
 *
 * #2436: the approval pick is a SERVER-ordered session command. The server
 * records it and applies the conversation's latest recorded posture at every
 * session start and turn start (the probe table itself is re-derived and
 * driven through the real routes, executor and orchestration service in
 * `src-server/routes/orchestration/__tests__/approval-posture.lifecycle.test.ts`).
 * What is left for the client, and what this suite drives through the real
 * composer handlers (`useChatInput`), the real send hook (`useSendMessage`,
 * which calls the real `dispatchForeground`), the real queued drain, the
 * real event fold (`handleOrchestrationEvent`), the real persistence
 * (`serializeActiveChats` / `hydrateActiveChats`) and the real
 * `ApprovalModeChip`, fed the way ChatDockBody feeds it:
 *
 * - a pick is sent as a `setApprovalMode` command at once when the chat has a
 *   session, and is otherwise queued and carried by the next send;
 * - no send re-asserts a posture (the #2334 resend bookkeeping is gone);
 * - the posture is folded from the stream by the server's own sequence;
 * - the chip is honest about requested, refused and confirmed.
 *
 * Only the network calls (`sendExecutionMessage`,
 * `setOrchestrationApprovalMode`) are stubbed, so each wire assertion reads
 * the exact payload the server would receive.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgent: () => null,
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));

vi.mock('../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ToastContext')>()),
  useToast: () => ({ showToast: vi.fn() }),
}));

// This Station's `AppConfig`; `defaultApprovalMode` is the layer below a
// session pick (#2144 slice 6).
const stationConfig = vi.hoisted(
  () => ({ current: undefined }) as { current: unknown },
);
vi.mock('../contexts/ConfigContext', () => ({
  useConfig: () => stationConfig.current,
}));

const interruptOrchestrationTurn = vi.hoisted(() => vi.fn());
const setOrchestrationApprovalMode = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  interruptOrchestrationTurn,
  setOrchestrationApprovalMode,
  telemetry: { track: vi.fn() },
  useSkillsQuery: () => ({ data: [] }),
  useProviderCommandsQuery: () => ({ data: [], refetch: async () => {} }),
  useRunSkill: () => ({ mutateAsync: vi.fn() }),
  useSkillDetailReader: () => vi.fn(),
  agentMcpPromptsQueryKey: (slug: string) => ['agent-mcp-prompts', slug],
  runAgentMcpPrompt: vi.fn(),
  useAgentMcpPromptsQuery: () => ({ data: undefined }),
  useEngineConnectionsQuery: () => ({ data: [] }),
  useConfigQuery: () => ({ data: undefined, error: null }),
  useAgentsQuery: () => ({ data: [], error: null }),
  useInvalidateQuery: () => vi.fn(),
}));

vi.mock('../contexts/ActiveChatsContext', async () => {
  const { activeChatsStore } = await import('../contexts/active-chats-store');
  return {
    useActiveChatActions: () => ({
      updateChat: activeChatsStore.updateChat.bind(activeChatsStore),
      clearInput: activeChatsStore.clearInput.bind(activeChatsStore),
      assignConversationId:
        activeChatsStore.assignConversationId.bind(activeChatsStore),
      addEphemeralMessage:
        activeChatsStore.addEphemeralMessage.bind(activeChatsStore),
      clearEphemeralMessages:
        activeChatsStore.clearEphemeralMessages.bind(activeChatsStore),
      addToInputHistory:
        activeChatsStore.addToInputHistory.bind(activeChatsStore),
      navigateHistoryUp:
        activeChatsStore.navigateHistoryUp.bind(activeChatsStore),
      navigateHistoryDown:
        activeChatsStore.navigateHistoryDown.bind(activeChatsStore),
    }),
    useActiveChatSelector: (
      sessionId: string,
      selector: (s: unknown) => unknown,
    ) => selector(activeChatsStore.getSnapshot()[sessionId] || null),
  };
});

vi.mock('../hooks/useStreamingMessage', () => ({
  useStreamingMessage: () => ({ clearStreamingMessage: vi.fn() }),
}));

const sendExecutionMessage = vi.hoisted(() => vi.fn());
const queueExecutionMessage = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  sendExecutionMessage,
  queueExecutionMessage,
}));

vi.mock('../hooks/useActiveChatSessions', async () => ({
  useSendMessage: (await import('../hooks/useActiveChatSessionMessaging'))
    .useSendMessage,
  useCancelMessage: () => vi.fn(),
}));

import type { ConversationInboxQueuedReceipt } from '@kontourai/station-contracts/orchestration';
import { ApprovalModeChip } from '../components/badges/ApprovalModeChip';
import { SessionModelPicker } from '../components/session/SessionModelPicker';
import {
  hydrateActiveChats,
  serializeActiveChats,
} from '../contexts/active-chats-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import { handleOrchestrationEvent } from '../hooks/orchestration/eventHandlers';
import {
  useCancelMessage,
  useSendMessage,
} from '../hooks/useActiveChatSessionMessaging';
import { useChatInput } from '../hooks/useChatInput';
import { sessionApprovalOverride } from '../utils/approvalMode';
import type { SelectableModel } from '../utils/modelCapabilities';

const SESSION_ID = 'approval-pick-session';
const modelX: SelectableModel = {
  id: 'model-x',
  name: 'X',
  originalId: 'model-x',
};

type OrchestrationEventInput = Parameters<typeof handleOrchestrationEvent>[1];
let clock = 0;
/**
 * The server's global sequence, as the SSE frame id carries it. Never reset:
 * it is per Station and outlives a test.
 */
let streamSeq = 1000;

/**
 * Folds one event as the stream delivers it: at the next server position,
 * unless the test names one (a frame delivered late).
 */
/** The engine the folded events come from. */
const engine = 'codex';

function fold(event: Record<string, unknown>, position = ++streamSeq) {
  clock += 1;
  handleOrchestrationEvent(
    'http://station.test',
    {
      provider: engine,
      threadId: SESSION_ID,
      createdAt: new Date(Date.UTC(2026, 8, 23, 0, 0, clock)).toISOString(),
      ...event,
    } as OrchestrationEventInput,
    undefined,
    undefined,
    position,
  );
}

/** A turn.started reporting the posture the engine applied. */
function turnStarted(
  turnId: string,
  applied: string | undefined,
  extra: Record<string, unknown> = {},
) {
  fold({
    method: 'turn.started',
    turnId,
    metadata: {
      ...(applied ? { approvalMode: applied } : {}),
      effectiveModel: 'model-x',
      effectiveModelOptions: {},
      ...extra,
    },
  });
}

function turnCompleted(turnId: string) {
  fold({ method: 'turn.completed', turnId });
}

/** A recorded posture decision, from any device, at a server position. */
function decided(approvalMode: string, position = ++streamSeq) {
  fold(
    {
      method: 'session.approval-mode-set',
      sessionId: SESSION_ID,
      approvalMode,
    },
    position,
  );
  return position;
}

function chat() {
  return activeChatsStore.getSnapshot()[SESSION_ID];
}

/** The "Approval mode set to …" notes this chat shows. */
function setNotes() {
  return (chat()?.ephemeralMessages ?? [])
    .map((message) => message.content)
    .filter((content) => content.startsWith('Approval mode set to'));
}

type Wire = {
  model?: { override?: string; options?: Record<string, unknown> };
  setApprovalMode?: string;
};

function renderComposer() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const composer = renderHook(
    () =>
      useChatInput({
        apiBase: 'http://station.test',
        sessionId: SESSION_ID,
        agentSlug: engine,
        conversationId: 'conv-1',
        availableModels: [modelX],
        agentDefaultModel: 'model-x',
      }),
    { wrapper },
  );
  const sender = renderHook(() => useSendMessage('http://station.test'), {
    wrapper,
  });
  const step = (fn: () => void) => {
    act(fn);
    composer.rerender();
  };
  /** Picks through the real composer handler and lets the command settle. */
  const pick = async (mode: string) => {
    await act(async () => {
      composer.result.current.handleApprovalModeChange(mode as never);
      await Promise.resolve();
    });
    composer.rerender();
  };
  /** Sends a turn through the real hook; returns what went on the wire. */
  const send = async (text = 'go', throughComposer = false): Promise<Wire> => {
    sendExecutionMessage.mockClear();
    await act(async () => {
      if (throughComposer) await composer.result.current.handleSend(text);
      else await sender.result.current(SESSION_ID, engine, 'conv-1', text);
    });
    composer.rerender();
    expect(sendExecutionMessage).toHaveBeenCalledTimes(1);
    const body = sendExecutionMessage.mock.calls[0]?.[1] as {
      target: { model?: Wire['model'] };
      setApprovalMode?: string;
    };
    return {
      ...(body.target.model ? { model: body.target.model } : {}),
      ...(body.setApprovalMode
        ? { setApprovalMode: body.setApprovalMode }
        : {}),
    };
  };
  return { composer, step, pick, send, sender };
}

/** The chip as ChatDockBody → ChatInputArea composes it. */
let unmountPill: (() => void) | undefined;
function renderPill() {
  unmountPill?.();
  const current = chat();
  const override = sessionApprovalOverride(current);
  ({ unmount: unmountPill } = render(
    <ApprovalModeChip
      engineConnectionId="codex"
      sessionOverride={override?.mode}
      sessionOverrideState={override?.state}
      lastAppliedApprovalMode={current.lastAppliedApprovalMode}
      onChange={vi.fn()}
    />,
  ));
  const chip = screen.getByRole('button', { name: /^Approval mode:/ });
  return {
    text: chip.querySelector('.chat-input__approval-chip-label')?.textContent,
    name: chip.getAttribute('aria-label') ?? '',
  };
}

/** A reload: serialize to storage and hydrate back into the store. */
function reload(persisted?: (chats: unknown[]) => unknown[]) {
  // Through JSON, as sessionStorage stores it.
  const stored = JSON.parse(
    JSON.stringify(serializeActiveChats(activeChatsStore.getSnapshot())),
  ) as unknown[];
  const rehydrated = hydrateActiveChats(
    (persisted ? persisted(stored) : stored) as Parameters<
      typeof hydrateActiveChats
    >[0],
  )[SESSION_ID];
  activeChatsStore.removeChat(SESSION_ID);
  activeChatsStore.initChat(SESSION_ID, {
    agentSlug: 'codex',
    agentName: 'Codex',
    title: 'Approval pick chat',
  });
  activeChatsStore.updateChat(SESSION_ID, rehydrated!);
  return rehydrated!;
}

/** The chat has a server session to record a decision on. */
function startedSession() {
  activeChatsStore.updateChat(SESSION_ID, {
    orchestrationSessionStarted: true,
    currentSessionId: SESSION_ID,
  });
}

describe('an approval pick as a server-ordered command (#2436)', () => {
  // #4162: the send receipt is the one place a client learns which engine a
  // Session it just started runs on, even when that Session's own
  // `session.started` arrived before the chat knew its id. The receipt's
  // engine names the Session only when the server says the send started it.
  describe('the engine connection a send receipt reports', () => {
    const receipt = (extra: Record<string, unknown>) =>
      sendExecutionMessage.mockImplementationOnce(async () => ({
        conversationId: 'conv-1',
        providerTurnId: 'provider-turn',
        target: { kind: 'agent', id: 'codex' },
        resolution: {
          engine: { kind: 'connection', connectionId: 'opencode' },
        },
        ...extra,
      }));

    test('a send that started a successor records its connection for it', async () => {
      startedSession();
      receipt({ sessionId: 'session-2', sessionStarted: true });
      const { send } = renderComposer();
      await send();
      expect(chat().currentSessionId).toBe('session-2');
      expect(chat().agentConnectionId).toBe('opencode');
      expect(chat().agentConnectionObservedFor).toBe('session-2');
    });

    test('a turn sent to a running Session keeps its connection', async () => {
      startedSession();
      activeChatsStore.updateChat(SESSION_ID, {
        agentConnectionObservedFor: SESSION_ID,
      });
      receipt({ sessionId: SESSION_ID });
      const { send } = renderComposer();
      await send();
      expect(chat().agentConnectionId).toBe('codex');
      expect(chat().agentConnectionObservedFor).toBe(SESSION_ID);
    });
  });

  beforeEach(() => {
    clock = 0;
    activeChatsStore.removeChat(SESSION_ID);
    activeChatsStore.initChat(SESSION_ID, {
      agentSlug: 'codex',
      agentName: 'Codex',
      title: 'Approval pick chat',
    });
    activeChatsStore.updateChat(SESSION_ID, {
      agentConnectionId: 'codex',
      provider: 'codex',
      executionMode: 'external',
      conversationId: 'conv-1',
    });
    // A Station that speaks the command: a send that carries a pick reports
    // what became of it (recorded, here).
    sendExecutionMessage.mockImplementation(
      async (_apiBase: string, body: { setApprovalMode?: string }) => ({
        conversationId: 'conv-1',
        sessionId: SESSION_ID,
        providerTurnId: 'provider-turn',
        target: { kind: 'agent', id: 'codex' },
        resolution: {},
        ...(body.setApprovalMode
          ? {
              approvalMode: {
                threadId: SESSION_ID,
                recorded: true,
                approvalMode: body.setApprovalMode,
                sequence: ++streamSeq,
              },
            }
          : {}),
      }),
    );
    queueExecutionMessage.mockImplementation(
      async (
        _apiBase: string,
        body: { conversationId: string; clientTurnId: string; message: string },
      ) => {
        const receipt: ConversationInboxQueuedReceipt = {
          outcome: 'queued',
          conversationId: body.conversationId,
          clientTurnId: body.clientTurnId,
          entry: {
            conversationId: body.conversationId,
            clientTurnId: body.clientTurnId,
            kind: 'follow-up',
            state: 'queued',
            position: 1,
            message: body.message,
            createdAt: '2026-09-23T00:00:00.000Z',
            updatedAt: '2026-09-23T00:00:00.000Z',
          },
        };
        return receipt;
      },
    );
    setOrchestrationApprovalMode.mockImplementation(
      async (input: { threadId: string; approvalMode: string }) => ({
        threadId: input.threadId,
        recorded: true,
        approvalMode: input.approvalMode,
        sequence: ++streamSeq,
      }),
    );
  });

  afterEach(() => {
    unmountPill = undefined;
    cleanup();
    activeChatsStore.removeChat(SESSION_ID);
    stationConfig.current = undefined;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  test('the send hook carries a slash prompt origin with its resolved text', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const handler = vi.fn().mockResolvedValue({
      text: 'prompt text',
      mcpPromptOrigin: {
        serverId: 'mail',
        name: 'summarize',
        receipt: 'opaque',
      },
    });
    const sender = renderHook(
      () =>
        useSendMessage('http://station.test', undefined, undefined, handler),
      { wrapper },
    );
    await act(async () => {
      await sender.result.current(
        SESSION_ID,
        'codex',
        'conv-1',
        '/mail:summarize',
      );
    });
    expect(sendExecutionMessage).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        message: 'prompt text',
        mcpPromptOrigin: {
          serverId: 'mail',
          name: 'summarize',
          receipt: 'opaque',
        },
      }),
      expect.anything(),
    );
  });

  test('with a session, a pick is sent as a command at once and folded at its sequence', async () => {
    startedSession();
    const { pick } = renderComposer();
    await pick('ask');

    // Sent now, before any send (the request module loads on first use).
    await waitFor(() =>
      expect(setOrchestrationApprovalMode).toHaveBeenCalledWith({
        threadId: SESSION_ID,
        approvalMode: 'ask',
        basedOnSequence: null,
        apiBase: 'http://station.test',
      }),
    );
    const recorded = await setOrchestrationApprovalMode.mock.results[0]?.value;
    expect(chat().approvalPosture).toBe('ask');
    expect(chat().approvalPostureSequence).toBe(recorded.sequence);
    expect(chat().queuedApprovalMode).toBeUndefined();
    expect(setNotes()).toEqual([
      'Approval mode set to **Ask first**; it applies from the next turn.',
    ]);
  });

  test('probe A: full access reads pending until the engine reports it, then Full access (not Default)', async () => {
    startedSession();
    const { pick, send } = renderComposer();
    await pick('never');
    expect(renderPill().text).toBe('Full access · pending');

    const wire = await send();
    // The server applies the recorded posture; the send carries none.
    expect(wire.setApprovalMode).toBeUndefined();
    expect(wire.model?.options ?? {}).not.toHaveProperty('approvalMode');
    act(() => turnStarted('t1', 'never'));
    expect(renderPill().text).toBe('Full access');
  });

  test('no send re-asserts a posture, confirmed or not (the #2334 resend is gone)', async () => {
    startedSession();
    const { pick, send } = renderComposer();
    await pick('auto');
    act(() => turnStarted('t1', 'auto'));
    act(() => turnCompleted('t1'));
    for (const turnId of ['t2', 't3']) {
      const wire = await send();
      expect(wire.setApprovalMode).toBeUndefined();
      expect(wire.model?.options ?? {}).not.toHaveProperty('approvalMode');
      act(() => turnStarted(turnId, 'auto'));
      act(() => turnCompleted(turnId));
    }
  });

  test('before the chat has a session, a pick is queued and carried by the first send, not in the model options', async () => {
    const { pick, send } = renderComposer();
    await pick('never');
    expect(setOrchestrationApprovalMode).not.toHaveBeenCalled();
    expect(chat().queuedApprovalMode).toBe('never');
    expect(setNotes()).toHaveLength(1);
    expect(renderPill().text).toBe('Full access · pending');

    const wire = await send();
    expect(wire.setApprovalMode).toBe('never');
    expect(wire.model?.options ?? {}).not.toHaveProperty('approvalMode');
    // Accepted: the server recorded it.
    expect(chat().queuedApprovalMode).toBeUndefined();
    expect(chat().approvalPosture).toBe('never');
    act(() => turnStarted('t1', 'never'));
    act(() => turnCompleted('t1'));
    // And the next send carries nothing.
    expect((await send()).setApprovalMode).toBeUndefined();
  });

  test('offline: a pick whose command fails stays queued and rides the next send', async () => {
    startedSession();
    setOrchestrationApprovalMode.mockRejectedValueOnce(new Error('offline'));
    const { pick, send } = renderComposer();
    await pick('ask');
    expect(chat().queuedApprovalMode).toBe('ask');
    expect(chat().approvalPosture).toBeUndefined();
    // Still queued, so it is still the pick that applies next turn.
    expect(setNotes()).toHaveLength(1);

    expect((await send()).setApprovalMode).toBe('ask');
    expect(chat().queuedApprovalMode).toBeUndefined();
  });

  test('a queued pick survives a reload and rides the next send', async () => {
    const { pick } = renderComposer();
    await pick('auto');
    cleanup();
    expect(reload()).toMatchObject({ queuedApprovalMode: 'auto' });
    const fresh = renderComposer();
    expect((await fresh.send()).setApprovalMode).toBe('auto');
  });

  test('a send that fails keeps the pick queued', async () => {
    const { pick, sender } = renderComposer();
    await pick('ask');
    sendExecutionMessage.mockRejectedValueOnce(new Error('network down'));
    await act(async () => {
      await sender.result
        .current(SESSION_ID, 'codex', 'conv-1', 'go')
        .catch(() => undefined);
    });
    expect(chat().queuedApprovalMode).toBe('ask');
  });

  /**
   * An offline replay the way `useOutboundQueueFlush` sends it: the queued
   * turn's own snapshot (captured at enqueue) as `executionSnapshot`.
   */
  test('an offline replay carries the chat CURRENT queued pick, not one captured with the turn', async () => {
    const { pick, sender } = renderComposer();
    await pick('never');
    const queuedAt = chat();
    const snapshot = {
      requestedModel: queuedAt.requestedModel,
      requestedProviderOptions: queuedAt.requestedProviderOptions,
      model: queuedAt.model,
      providerOptions: queuedAt.providerOptions,
    };
    await pick('ask');
    sendExecutionMessage.mockClear();
    await act(async () => {
      await sender.result.current(
        SESSION_ID,
        'codex',
        'conv-1',
        'queued',
        undefined,
        undefined,
        'queued-turn',
        { executionSnapshot: snapshot },
      );
    });
    const body = sendExecutionMessage.mock.calls[0]?.[1] as {
      setApprovalMode?: string;
    };
    expect(body.setApprovalMode).toBe('ask');
  });

  test('probe D: an unrecorded pick blocks inbox handoff until recorded; Station then owns the follow-up', async () => {
    const { pick, sender } = renderComposer();
    await act(async () => {
      await sender.result.current(SESSION_ID, 'codex', 'conv-1', 'first');
    });
    act(() => turnStarted('t1', undefined));
    setOrchestrationApprovalMode.mockRejectedValueOnce(new Error('offline'));
    await pick('ask');
    expect(chat().queuedApprovalMode).toBe('ask');
    sendExecutionMessage.mockClear();
    await act(async () => {
      await sender.result.current(
        SESSION_ID,
        'codex',
        'conv-1',
        'follow-up',
        undefined,
        undefined,
        undefined,
        { queueOnBusy: true },
      );
    });
    expect(queueExecutionMessage).not.toHaveBeenCalled();
    expect(sendExecutionMessage).not.toHaveBeenCalled();
    expect(chat().queuedApprovalMode).toBe('ask');
    expect(chat().input).toBe('follow-up');

    await pick('auto');
    await pick('ask');
    expect(chat().queuedApprovalMode).toBeUndefined();
    await act(async () => {
      await sender.result.current(
        SESSION_ID,
        'codex',
        'conv-1',
        'follow-up',
        undefined,
        undefined,
        undefined,
        { queueOnBusy: true },
      );
    });
    expect(queueExecutionMessage).toHaveBeenCalledOnce();
    expect(queueExecutionMessage).toHaveBeenCalledWith(
      'http://station.test',
      expect.objectContaining({
        conversationId: 'conv-1',
        message: 'follow-up',
        clientTurnId: expect.any(String),
        setApprovalMode: undefined,
        setApprovalModeBasedOn: undefined,
      }),
      expect.any(Object),
    );
    expect(chat().queuedMessages).toEqual([]);
    act(() => turnCompleted('t1'));
    await vi.dynamicImportSettled();
    expect(sendExecutionMessage).not.toHaveBeenCalled();
    expect(queueExecutionMessage).toHaveBeenCalledOnce();
  });

  describe('the fold is by server sequence, never by arrival', () => {
    test("another device's decision updates the chip, and the engine report keeps it honest", async () => {
      startedSession();
      const { pick } = renderComposer();
      await pick('never');
      act(() => turnStarted('t1', 'never'));
      expect(renderPill().text).toBe('Full access');
      // The phone tightens.
      act(() => {
        decided('ask');
      });
      expect(chat().approvalPosture).toBe('ask');
      const pill = renderPill();
      expect(pill.text).toBe('Ask · pending');
      expect(pill.name).toMatch(/the engine still reports full access/);
    });

    test('a decision delivered late, from an older position, does not replace a newer one', async () => {
      startedSession();
      const { pick } = renderComposer();
      await pick('ask');
      const current = chat().approvalPostureSequence!;
      act(() => {
        decided('never', current - 1);
      });
      expect(chat().approvalPosture).toBe('ask');
    });

    test('a re-pick of the same posture on another device is visible and ordered', async () => {
      startedSession();
      const { pick } = renderComposer();
      await pick('ask');
      const before = chat().approvalPostureSequence!;
      act(() => {
        decided('never');
      });
      const phoneRepick = decided('ask');
      expect(chat().approvalPosture).toBe('ask');
      expect(chat().approvalPostureSequence).toBe(phoneRepick);
      expect(phoneRepick).toBeGreaterThan(before);
    });

    test("this device's own command result, arriving after its SSE frame, is a no-op", async () => {
      startedSession();
      let resolveCommand: (value: unknown) => void = () => {};
      setOrchestrationApprovalMode.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCommand = resolve;
          }),
      );
      const { pick } = renderComposer();
      await pick('ask');
      const framePosition = decided('ask');
      // Meanwhile the phone decides never; then the command result lands.
      decided('never');
      await act(async () => {
        resolveCommand({
          threadId: SESSION_ID,
          recorded: true,
          approvalMode: 'ask',
          sequence: framePosition,
        });
        await Promise.resolve();
      });
      expect(chat().approvalPosture).toBe('never');
      expect(chat().queuedApprovalMode).toBeUndefined();
    });
  });

  test('a Default pick is a command too; the chip shows the defaults, and a live session is sent no posture', async () => {
    startedSession();
    act(() =>
      fold({ method: 'session.state-changed', from: 'starting', to: 'idle' }),
    );
    const { pick, send } = renderComposer();
    await pick('never');
    await pick('connection-default');
    expect(setOrchestrationApprovalMode).toHaveBeenLastCalledWith(
      expect.objectContaining({ approvalMode: 'connection-default' }),
    );
    expect(chat().approvalPosture).toBe('connection-default');
    expect(renderPill().text).toBe('Default');
    const wire = await send();
    expect(wire.setApprovalMode).toBeUndefined();
    expect(wire.model?.options ?? {}).not.toHaveProperty('approvalMode');
    // What the engine applied is what the chip names (#2409).
    act(() => turnStarted('t1', 'ask'));
    expect(renderPill().name).toMatch(/^Approval mode: Ask — Ask first/);
  });

  test('T3: the Station default is not sent for a new session when a posture is recorded', async () => {
    stationConfig.current = { defaultApprovalMode: 'never' };
    startedSession();
    const { pick, send } = renderComposer();
    await pick('ask');
    act(() => fold({ method: 'session.exited', exitCode: 0 }));
    const wire = await send();
    expect(wire.model?.options ?? {}).not.toHaveProperty('approvalMode');
  });

  test('control: with no pick, a new session is sent no posture at all; the server applies the defaults', async () => {
    stationConfig.current = { defaultApprovalMode: 'never' };
    const { send } = renderComposer();
    const wire = await send();
    expect(wire.model?.options ?? {}).not.toHaveProperty('approvalMode');
    expect(wire.setApprovalMode).toBeUndefined();
  });

  describe('compare-and-set and authority (#2436 fix round)', () => {
    test('the pick names the decision the chat had folded, and a superseded pick is dropped with a note', async () => {
      startedSession();
      const seen = decided('auto');
      setOrchestrationApprovalMode.mockImplementationOnce(
        async (input: {
          threadId: string;
          basedOnSequence: number | null;
        }) => ({
          threadId: input.threadId,
          recorded: false,
          approvalMode: 'ask',
          sequence: seen + 5,
        }),
      );
      const { pick } = renderComposer();
      await pick('never');
      expect(setOrchestrationApprovalMode).toHaveBeenCalledWith(
        expect.objectContaining({ basedOnSequence: seen }),
      );
      expect(chat().queuedApprovalMode).toBeUndefined();
      expect(chat().approvalPosture).toBe('ask');
      expect(
        (chat().ephemeralMessages ?? []).some((message) =>
          /was not applied: another device had already set it to \*\*Ask first\*\*/.test(
            message.content,
          ),
        ),
      ).toBe(true);
      // A superseded pick never first reads as set.
      expect(setNotes()).toEqual([]);
    });

    test('a carried pick the server dropped is cleared, with the standing posture and a note', async () => {
      const { pick, send } = renderComposer();
      await pick('never');
      sendExecutionMessage.mockImplementationOnce(async () => ({
        conversationId: 'conv-1',
        sessionId: SESSION_ID,
        providerTurnId: 'provider-turn',
        target: { kind: 'agent', id: 'codex' },
        resolution: {},
        approvalMode: {
          threadId: SESSION_ID,
          recorded: false,
          approvalMode: 'ask',
          sequence: ++streamSeq,
        },
      }));
      await send();
      expect(chat().queuedApprovalMode).toBeUndefined();
      expect(chat().approvalPosture).toBe('ask');
    });

    test('HIGH-1: a send whose Station reports nothing about the pick (an older one) leaves it queued', async () => {
      const { pick, send } = renderComposer();
      await pick('ask');
      sendExecutionMessage.mockImplementationOnce(async () => ({
        conversationId: 'conv-1',
        sessionId: SESSION_ID,
        providerTurnId: 'provider-turn',
        target: { kind: 'agent', id: 'codex' },
        resolution: {},
      }));
      await send();
      expect(chat().queuedApprovalMode).toBe('ask');
      expect(chat().approvalPosture).toBeUndefined();
      expect(renderPill().text).toBe('Ask');
      expect(renderPill().name).toMatch(/requested; takes effect next turn/);
      act(() => turnStarted('t1', 'ask'));
      act(() => turnCompleted('t1'));
      // So the next send carries it again.
      expect((await send()).setApprovalMode).toBe('ask');
    });

    test('a refused full access (no grant) is dropped from the queue with a note, not retried', async () => {
      startedSession();
      setOrchestrationApprovalMode.mockRejectedValueOnce(
        Object.assign(new Error('not allowed'), {
          code: 'approval-full-access-not-granted',
        }),
      );
      const { pick, send } = renderComposer();
      await pick('never');
      expect(chat().queuedApprovalMode).toBeUndefined();
      expect(
        (chat().ephemeralMessages ?? []).some((message) =>
          /Full access was not applied/.test(message.content),
        ),
      ).toBe(true);
      // The refusal is the only word on it: no "set to full access" first.
      expect(setNotes()).toEqual([]);
      expect((await send()).setApprovalMode).toBeUndefined();
    });

    test('#1796: the note carries the refusal’s structure, not its prose', async () => {
      startedSession();
      const details = {
        requested: 'never',
        requester: {
          kind: 'device',
          deviceId: 'ffb80147',
          deviceName: 'Laptop CLI',
        },
        station: {},
        grant: {
          by: 'operator',
          scope: 'approval:full-access',
          uiSteps: ["Open the Station desktop app on the Station's host."],
          cli: 'station environment access scope ffb80147 --add approval:full-access',
        },
      };
      setOrchestrationApprovalMode.mockRejectedValueOnce(
        Object.assign(new Error('**server prose, never rendered**'), {
          code: 'approval-full-access-not-granted',
          details,
        }),
      );
      const { pick } = renderComposer();
      await pick('never');
      const notice = (chat().ephemeralMessages ?? []).at(-1);
      expect(notice?.content).toBe('Full access was not applied.');
      expect(notice?.fullAccessRefusal).toEqual({
        outcome: 'pick-not-applied',
        details,
      });
    });
  });

  test('a refused full access shows it needs a restart, and nothing is resent', async () => {
    startedSession();
    const { pick, send } = renderComposer();
    await pick('never');
    act(() =>
      fold({
        method: 'runtime.warning',
        severity: 'warning',
        message: 'Full-access mode requires restarting the session.',
        code: 'approval-escalation-requires-restart',
        details: {
          requestedApprovalMode: 'never',
          revertToApprovalMode: 'ask',
        },
      }),
    );
    act(() => turnStarted('t1', 'ask', { approvalEscalationRejected: true }));
    act(() => turnCompleted('t1'));
    const pill = renderPill();
    expect(pill.text).toBe('Full access · needs restart');
    expect(pill.name).not.toMatch(/next turn/);
    const wire = await send();
    expect(wire.setApprovalMode).toBeUndefined();
    expect(wire.model?.options ?? {}).not.toHaveProperty('approvalMode');
  });

  test('model controls are untouched by an approval pick', async () => {
    const { composer, step, pick, send } = renderComposer();
    step(() => composer.result.current.handleModelSelect(modelX));
    step(() =>
      composer.result.current.handleModelRuntimeOptionChange('effort', 'low'),
    );
    await pick('ask');
    expect(chat().requestedProviderOptions).toEqual({ effort: 'low' });
    const wire = await send();
    expect(wire.model?.options).toEqual({ effort: 'low' });
    expect(wire.setApprovalMode).toBe('ask');
  });

  test('a confirmed reset uses the new model’s reported options for the next pick', () => {
    startedSession();
    activeChatsStore.updateChat(SESSION_ID, {
      defaultModel: modelX.id,
      model: 'previous-model',
      providerOptions: { effort: 'low' },
    });
    const { composer, step } = renderComposer();
    step(() => composer.result.current.handleModelReset());
    step(() =>
      fold({
        method: 'session.configured',
        metadata: {
          effectiveModel: modelX.id,
          effectiveModelOptions: { effort: 'high' },
        },
      }),
    );
    expect(chat().requestedModel).toBeUndefined();
    expect(chat().requestedProviderOptions).toBeUndefined();
    expect(chat().providerOptions).toEqual({ effort: 'high' });
    step(() =>
      composer.result.current.handleModelRuntimeOptionChange('fastMode', true),
    );
    expect(chat().requestedProviderOptions).toEqual({
      effort: 'high',
      fastMode: true,
    });
  });

  test.each([false, true])(
    'a model reset keeps the queued approval and only later options (Fast mode picked: %s)',
    async (pickFast) => {
      activeChatsStore.updateChat(SESSION_ID, {
        model: 'previous-model',
        providerOptions: { effort: 'high', thinking: false },
        requestedModel: 'previous-model',
        requestedProviderOptions: { effort: 'low' },
      });
      const { composer, step, pick, send } = renderComposer();
      await pick('ask');
      step(() => composer.result.current.handleModelReset());
      if (pickFast) {
        step(() =>
          composer.result.current.handleModelRuntimeOptionChange(
            'fastMode',
            true,
          ),
        );
      }
      const wire = await send('Use the default model', true);
      expect(wire.setApprovalMode).toBe('ask');
      expect(wire.model).toEqual(
        pickFast ? { options: { fastMode: true } } : undefined,
      );
    },
  );

  test.each([false, true])(
    'sends options alone on replies using the picker with agent scope %s',
    async (agentEngineScoped) => {
      vi.stubGlobal('matchMedia', () => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      startedSession();
      activeChatsStore.updateChat(SESSION_ID, {
        model: modelX.id,
        requestedModel: null,
        requestedProviderOptions: {},
      });
      const { composer, send } = renderComposer();
      const models: SelectableModel[] = [
        {
          ...modelX,
          capabilities: {
            supportsFastMode: true,
            supportsEffort: true,
            supportedEffortLevels: ['low', 'high'],
          },
        },
      ];
      const picker = () => (
        <SessionModelPicker
          models={models}
          currentModel={modelX.id}
          agentEngineScoped={agentEngineScoped}
          runtimeOptions={
            chat().requestedProviderOptions ?? chat().providerOptions
          }
          onRuntimeOptionChange={
            composer.result.current.handleModelRuntimeOptionChange
          }
          onSelect={composer.result.current.handleModelSelect}
          onClose={composer.result.current.handleModelClose}
        />
      );
      const { rerender } = render(picker());
      fireEvent.click(screen.getByRole('checkbox', { name: 'Fast mode' }));
      rerender(picker());
      fireEvent.click(screen.getByRole('radio', { name: 'High' }));
      expect((await send('Use Fast mode and high effort', true)).model).toEqual(
        {
          options: { fastMode: true, effort: 'high' },
        },
      );

      act(() =>
        turnStarted('t1', undefined, {
          effectiveModelOptions: { fastMode: true, effort: 'high' },
        }),
      );
      act(() => turnCompleted('t1'));
      rerender(picker());
      fireEvent.click(screen.getByRole('checkbox', { name: 'Fast mode' }));
      rerender(picker());
      fireEvent.click(
        agentEngineScoped
          ? screen.getByRole('button', { name: 'Use default effort' })
          : screen.getByRole('radio', { name: 'Model default' }),
      );
      expect(
        (await send('Turn Fast mode off and use default effort', true)).model,
      ).toEqual({
        options: { fastMode: false },
      });
    },
  );

  describe('migration of persisted picks (#2436 §5)', () => {
    function persistWith(fields: Record<string, unknown>) {
      renderComposer();
      cleanup();
      return reload((stored) =>
        stored.map((entry) =>
          (entry as { sessionId: string }).sessionId === SESSION_ID
            ? { ...(entry as object), ...fields }
            : entry,
        ),
      );
    }

    test("main's options-bag Ask becomes a queued pick and leaves the bag", async () => {
      const restored = persistWith({
        requestedProviderOptions: { effort: 'low', approvalMode: 'ask' },
      });
      expect(restored.queuedApprovalMode).toBe('ask');
      expect(restored.requestedProviderOptions).toEqual({ effort: 'low' });
      const fresh = renderComposer();
      expect((await fresh.send()).setApprovalMode).toBe('ask');
    });

    test('a confirmed or options-bag full access is dropped, never re-escalated from stale state', () => {
      expect(
        persistWith({ providerOptions: { approvalMode: 'never' } })
          .queuedApprovalMode,
      ).toBeUndefined();
      expect(
        persistWith({ approvalModeOverride: 'never' }).queuedApprovalMode,
      ).toBeUndefined();
    });

    test("the unreleased #2334 branch's pending Ask is kept", () => {
      expect(
        persistWith({ pendingApprovalMode: 'ask' }).queuedApprovalMode,
      ).toBe('ask');
    });

    test("the unreleased #2334 branch's pending full access is dropped, not carried", () => {
      expect(
        persistWith({ pendingApprovalMode: 'never' }).queuedApprovalMode,
      ).toBeUndefined();
    });
  });

  /** Drives a queued follow-up to its drained dispatch. */
  async function drainFollowUp() {
    const { composer, step, sender } = renderComposer();
    step(() => composer.result.current.handleModelSelect(modelX));
    await act(async () => {
      await sender.result.current(SESSION_ID, 'codex', 'conv-1', 'first');
    });
    act(() => turnStarted('t1', undefined));
    // A locally retained queue from before Station accepted inbox handoffs.
    act(() =>
      activeChatsStore.updateChat(SESSION_ID, {
        queuedMessages: ['follow-up'],
        queuedMessageMetadata: [{ id: 'offline-follow-up', mode: 'queue' }],
      }),
    );
    sendExecutionMessage.mockClear();
    act(() => turnCompleted('t1'));
    await vi.waitFor(() => expect(sendExecutionMessage).toHaveBeenCalled(), {
      timeout: 2000,
    });
    const [, drained] = sendExecutionMessage.mock.calls[0] ?? [];
    const clientTurnId = (drained as { clientTurnId: string }).clientTurnId;
    return { clientTurnId };
  }

  test("LOW-1: the drained follow-up's turn.started reconciles its optimistic row, not a second copy", async () => {
    const { clientTurnId } = await drainFollowUp();
    expect(chat().pendingClientTurnId).toBe(clientTurnId);
    act(() =>
      fold({
        method: 'turn.started',
        turnId: 't2',
        prompt: 'follow-up',
        metadata: { effectiveModel: 'model-x', effectiveModelOptions: {} },
      }),
    );
    const rows = (chat().messages ?? []).filter(
      (message) => message.role === 'user' && message.content === 'follow-up',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ turnId: 't2' });
    expect(chat().pendingClientTurnId).toBeUndefined();
  });

  test('LOW-1: Stop before the drained follow-up starts binds its cancel to that dispatch', async () => {
    const { clientTurnId } = await drainFollowUp();
    interruptOrchestrationTurn.mockResolvedValue({
      outcome: 'pending-turn-start',
      threadId: SESSION_ID,
    });
    const cancel = renderHook(() => useCancelMessage('http://station.test'));
    await act(async () => {
      await cancel.result.current(SESSION_ID);
    });
    expect(interruptOrchestrationTurn).toHaveBeenCalledWith(
      expect.objectContaining({ clientTurnId }),
    );
  });
});
