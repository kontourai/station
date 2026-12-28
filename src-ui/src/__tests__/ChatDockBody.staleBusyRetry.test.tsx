import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
/**
 * @vitest-environment jsdom
 *
 * A `busy` open resolution is an authoritative wait on the active turn, and
 * only three things re-prove it: the terminal turn event (turnHandlers), a
 * child change (snapshotHandlers), or a reload (hydrate seeds pending). Miss
 * the terminal — a backgrounded phone across a long turn — and the composer
 * sits draft-only with Send dead: `recoveryOpen` owns Retry + Start new,
 * `resolvingOpen` owns Start new, `busy` owned nothing.
 *
 * Every test here is that stuck shape: a resolved-canContinue-false
 * resolution with no turn in flight locally, the exact state a missed
 * `turn.completed` leaves behind.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const agentsMock = vi.hoisted(() => ({ current: [] as any[] }));
const transcriptMock = vi.hoisted(() => ({
  events: [] as any[],
  enabled: false,
  settled: true,
  messages: [] as any[],
}));
const chatInputPropsMock = vi.hoisted(() => ({
  current: null as Record<string, any> | null,
}));
const queuedMessagesPropsMock = vi.hoisted(() => ({
  current: null as Record<string, any> | null,
}));
const realControlsMock = vi.hoisted(() => ({ enabled: false }));
const steerOrchestrationTurnMock = vi.hoisted(() => vi.fn());
const listConversationInboxMock = vi.hoisted(() => vi.fn());
const scopeMock = vi.hoisted(() => ({ current: undefined as any }));
const addEphemeralMessageMock = vi.hoisted(() => vi.fn());
const cancelTurnMock = vi.hoisted(() => vi.fn());
const handleSendMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  steerOrchestrationTurn: (...args: unknown[]) =>
    steerOrchestrationTurnMock(...args),
}));
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  listConversationInbox: (...args: unknown[]) =>
    listConversationInboxMock(...args),
}));

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'test', name: 'Test Station' },
    captureCredentialEvidence: () => undefined,
  }),
}));

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => agentsMock.current,
  useAgentsLoaded: () => true,
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:3242' }),
  useHostRequestAuthorityScope: () => scopeMock.current,
}));

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('../contexts/NavigationContext', () => {
  const navigation = () => ({ navigate: vi.fn() });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { alias: 'operator' } }),
}));

vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({
    updateChat: vi.fn(),
    clearEphemeralMessages: vi.fn(),
    addEphemeralMessage: addEphemeralMessageMock,
  }),
}));

vi.mock('../contexts/MessageContextContext', () => ({
  useMessageContextContext: () => ({ getComposedContext: () => '' }),
}));

vi.mock('../hooks/useACPConnections', () => ({
  useACPConnections: () => ({ data: [] }),
}));
vi.mock('../hooks/useShareReceiver', () => ({
  useShareReceiver: () => {},
}));

vi.mock('../hooks/useSTT', () => ({
  useSTT: () => ({
    supported: false,
    state: 'idle',
    transcript: '',
    startListening: vi.fn(),
    stopListening: vi.fn(),
  }),
}));

vi.mock('../hooks/useTTS', () => ({
  useTTS: () => ({
    supported: false,
    speaking: false,
    speak: vi.fn(),
    cancel: vi.fn(),
  }),
}));

vi.mock('../hooks/orchestration/useActiveChatTranscript', () => ({
  useActiveChatTranscript: () => ({
    enabled: transcriptMock.enabled,
    messages: transcriptMock.messages,
    events: transcriptMock.events,
    hasMore: false,
    loading: false,
    settled: transcriptMock.settled,
    upgradeRequired: false,
    loadOlder: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
  }),
}));

vi.mock('../components/chat/ChatInputArea', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../components/chat/ChatInputArea')>();
  return {
    ChatInputArea: (props: Record<string, any>) => {
      chatInputPropsMock.current = props;
      const Actual = actual.ChatInputArea;
      return realControlsMock.enabled ? (
        <Actual {...(props as React.ComponentProps<typeof Actual>)} />
      ) : (
        <div data-testid="chat-input-area" />
      );
    },
  };
});

vi.mock('../components/chat/QueuedMessages', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../components/chat/QueuedMessages')>();
  return {
    QueuedMessages: (props: Record<string, any>) => {
      queuedMessagesPropsMock.current = props;
      const Actual = actual.QueuedMessages;
      return realControlsMock.enabled ? (
        <Actual {...(props as React.ComponentProps<typeof Actual>)} />
      ) : (
        <div data-testid="queued-messages" />
      );
    },
  };
});

import { ChatDockBody } from '../components/chat-dock/ChatDockBody';
import { activeChatsStore } from '../contexts/active-chats-store';
import { PreviewProvider } from '../contexts/PreviewContext';
import type { ChatSession } from '../types';

/** The stale wait: resolved, refused, still naming the finished turn. */
function busyResolution() {
  return {
    status: 'resolved',
    conversation: {
      id: 'thread-busy',
      source: 'runtime',
      agentSlug: 'codex',
      title: 'A chat whose turn finished elsewhere',
      createdAt: '2026-09-26T15:37:35.489Z',
      updatedAt: '2026-09-26T16:05:20.145Z',
      messageCount: 2,
      mutable: false,
      answerability: { answerable: true },
    },
    currentSessionId: 'thread-busy',
    transcript: { available: true, owner: 'runtime', messageCount: 2 },
    canContinue: false,
    continuationPending: true,
    answerability: { answerable: true },
    recoveryActions: [],
  } as any;
}

function buildChatInput() {
  return {
    quotes: [],
    quotedDraftText: '',
    removeQuote: vi.fn(),
    input: 'a drafted follow-up',
    attachments: [],
    attachmentStages: [],
    textareaRef: { current: null },
    currentModel: undefined,
    canModelSelect: false,
    modelQuery: null,
    commandQuery: null,
    slashCommands: [],
    handleInputChange: vi.fn(),
    handleSend: handleSendMock,
    handleCancel: cancelTurnMock,
    handleClearInput: vi.fn(),
    handleAddAttachments: vi.fn(),
    handleRemoveAttachment: vi.fn(),
    handleClearAttachments: vi.fn(),
    handleModelSelect: vi.fn(),
    handleModelReset: vi.fn(),
    handleModelClose: vi.fn(),
    handleModelOpen: vi.fn(),
    handleModelRuntimeOptionChange: vi.fn(),
    handleApprovalModeChange: vi.fn(),
    handleCommandSelect: vi.fn(async () => {}),
    handleCommandClose: vi.fn(),
    handleHistoryUp: vi.fn(),
    handleHistoryDown: vi.fn(),
    updateFromInput: vi.fn(),
    closeAll: vi.fn(),
  };
}

function buildSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'thread-busy',
    agentSlug: agentId('codex'),
    agentName: 'Codex',
    title: 'A chat whose turn finished elsewhere',
    source: 'manual',
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: 'idle',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [],
    ...overrides,
  } as ChatSession;
}

function renderDock({
  session = buildSession({
    conversationOpenState: busyResolution(),
  }),
  onRetryConversationOpen,
  omitRetry = false,
}: {
  session?: ChatSession;
  onRetryConversationOpen?: () => void;
  omitRetry?: boolean;
} = {}) {
  transcriptMock.events = [];
  agentsMock.current = [{ slug: agentId('codex'), name: 'Codex' }];
  const retryHandler = omitRetry
    ? undefined
    : (onRetryConversationOpen ?? vi.fn());
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PreviewProvider>
        <ChatDockBody
          activeSession={session}
          activeOrchestrationSession={null}
          activeOrchestrationSessionRead="absent"
          onRetryOrchestrationSessions={vi.fn()}
          onRetryConversationOpen={retryHandler}
          chatFontSize={14}
          dockHeight={400}
          showStatsPanel={false}
          modelSupportsAttachments={false}
          fileAttachmentsSupported={false}
          availableModels={[]}
          chatInput={buildChatInput() as any}
          setShowStatsPanel={vi.fn()}
        />
      </PreviewProvider>
    </QueryClientProvider>,
  );
}

describe('ChatDockBody stale busy wait', () => {
  beforeEach(() => {
    agentsMock.current = [];
    transcriptMock.events = [];
    transcriptMock.enabled = false;
    transcriptMock.settled = true;
    transcriptMock.messages = [];
    chatInputPropsMock.current = null;
    queuedMessagesPropsMock.current = null;
    realControlsMock.enabled = false;
    steerOrchestrationTurnMock.mockReset();
    listConversationInboxMock.mockReset();
    scopeMock.current = undefined;
    addEphemeralMessageMock.mockReset();
    cancelTurnMock.mockReset();
    handleSendMock.mockClear();
  });

  // A refused steer is a send that did not go: the short-dock composer line
  // repeats it, so the notice carries sendFailure. (A steer whose delivery
  // cannot be confirmed is held as unconfirmed since #3127, not a failure.)
  test.each([false, true])(
    'a refused steer is a send-failure notice (typed conflict=%s)',
    async (conflict) => {
      if (conflict)
        steerOrchestrationTurnMock.mockRejectedValueOnce(
          Object.assign(new Error('key names different input'), {
            code: 'client_turn_input_conflict',
            status: 409,
            stationEnvelope: true,
          }),
        );
      else
        steerOrchestrationTurnMock.mockResolvedValueOnce({
          outcome: 'no-active-turn',
        });
      // The steer path reads the held message from the store (#3127).
      activeChatsStore.initChat('thread-busy');
      activeChatsStore.updateChat('thread-busy', {
        queuedMessages: ['steer me'],
        queuedMessageMetadata: [{ id: 'steer-1', mode: 'steer' }],
      });
      renderDock({
        session: buildSession({
          queuedMessages: ['steer me'],
          queuedMessageMetadata: [{ id: 'steer-1', mode: 'steer' }],
          status: 'sending',
          orchestrationProvider: 'claude',
          orchestrationDurability: STEERING_ENGINE_DURABILITY,
          orchestrationSessionStarted: true,
          orchestrationTurnOpen: true,
        } as Partial<ChatSession>),
      });
      await screen.findByTestId('queued-messages');
      const onSteer = queuedMessagesPropsMock.current?.onSteer;
      expect(onSteer).toBeTypeOf('function');
      await act(async () => {
        await onSteer('steer me', 'steer-1');
      });
      expect(steerOrchestrationTurnMock).toHaveBeenCalledTimes(1);
      expect(addEphemeralMessageMock).toHaveBeenCalledWith(
        'thread-busy',
        expect.objectContaining({ role: 'system', sendFailure: true }),
      );
    },
  );

  test('an unanswered inbox steer is reconciled through the inbox without invoking the adapter', async () => {
    scopeMock.current = {
      apiBase: 'http://localhost:3242',
      authorityKey: 'owner',
      isCurrent: () => true,
    };
    listConversationInboxMock.mockResolvedValueOnce([
      {
        kind: 'steer',
        ownedByCaller: true,
        expectedHead: '["thread",1]',
        clientTurnId: 'steer-1',
        message: 'steer me',
        state: 'unconfirmed',
      },
    ]);
    activeChatsStore.initChat('thread-busy');
    const metadata = [
      {
        id: 'steer-1',
        mode: 'steer' as const,
        delivery: 'indeterminate' as const,
        inboxSteerConversationId: 'conversation-a',
        inboxSteerHead: '["thread",1]',
      },
    ];
    activeChatsStore.updateChat('thread-busy', {
      queuedMessages: ['steer me'],
      queuedMessageMetadata: metadata,
    });
    renderDock({
      session: buildSession({
        queuedMessages: ['steer me'],
        queuedMessageMetadata: metadata,
        status: 'sending',
        orchestrationProvider: 'claude',
        orchestrationDurability: STEERING_ENGINE_DURABILITY,
        orchestrationSessionStarted: true,
        orchestrationTurnOpen: true,
      } as Partial<ChatSession>),
    });
    await screen.findByTestId('queued-messages');
    await act(async () => {
      await queuedMessagesPropsMock.current?.onSteer('steer me', 'steer-1');
    });
    expect(listConversationInboxMock).toHaveBeenCalledWith(
      'http://localhost:3242',
      'conversation-a',
      expect.any(Object),
    );
    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    expect(
      activeChatsStore.getSnapshot()['thread-busy'].queuedMessages,
    ).toEqual([]);
  });

  test('a legacy inbox steer without its original head remains held', async () => {
    scopeMock.current = {
      apiBase: 'http://localhost:3242',
      authorityKey: 'owner',
      isCurrent: () => true,
    };
    listConversationInboxMock.mockResolvedValueOnce([
      {
        kind: 'steer',
        ownedByCaller: true,
        expectedHead: '["thread",1]',
        clientTurnId: 'legacy',
        message: 'keep me',
        state: 'sent',
      },
    ]);
    activeChatsStore.initChat('thread-busy');
    const metadata = [
      {
        id: 'legacy',
        mode: 'steer' as const,
        delivery: 'indeterminate' as const,
        inboxSteerConversationId: 'conversation-a',
      },
    ];
    activeChatsStore.updateChat('thread-busy', {
      queuedMessages: ['keep me'],
      queuedMessageMetadata: metadata,
    });
    renderDock({
      session: buildSession({
        queuedMessages: ['keep me'],
        queuedMessageMetadata: metadata,
        status: 'sending',
        orchestrationProvider: 'claude',
        orchestrationDurability: STEERING_ENGINE_DURABILITY,
        orchestrationSessionStarted: true,
        orchestrationTurnOpen: true,
      } as Partial<ChatSession>),
    });
    await screen.findByTestId('queued-messages');
    await act(async () => {
      await queuedMessagesPropsMock.current?.onSteer('keep me', 'legacy');
    });
    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    expect(
      activeChatsStore.getSnapshot()['thread-busy'].queuedMessages,
    ).toEqual(['keep me']);
  });

  test.each([false, true])(
    'keeps the canonical Stop action while the composer loads (pending=%s)',
    async (stopPending) => {
      realControlsMock.enabled = true;
      renderDock({ session: buildSession({ status: 'sending', stopPending }) });
      expect(
        screen.getByRole('status', { name: 'Loading composer' }),
      ).toBeTruthy();
      const name = stopPending
        ? 'Stop requested — waiting for the engine'
        : 'Stop the current turn';
      const stop = screen.getByRole('button', { name });
      // It keeps keyboard focus while it stops, so it isn't `disabled`.
      expect(stop.hasAttribute('disabled')).toBe(false);
      expect(stop.getAttribute('aria-disabled')).toBe(
        stopPending ? 'true' : null,
      );
      fireEvent.click(stop);
      expect(cancelTurnMock).toHaveBeenCalledTimes(stopPending ? 0 : 1);
      const composer = await screen.findByRole<HTMLTextAreaElement>('textbox');
      expect(composer.value).toBe('a drafted follow-up');
      expect(screen.getAllByRole('button', { name })).toHaveLength(1);
    },
  );

  test('the reported shape stays draftable with Send dead', async () => {
    renderDock();
    await waitFor(() => expect(chatInputPropsMock.current).not.toBeNull());
    expect(chatInputPropsMock.current?.disabled).toBe(true);
    expect(chatInputPropsMock.current?.allowDraftWhileDisabled).toBe(true);
    // No Stop/Queue takeover: nothing is in flight locally.
    expect(chatInputPropsMock.current?.turnInFlight).toBe(false);
  });

  test('a busy wait with no turn in flight reconciles in the background and falls back to Check again after exhaustion', async () => {
    vi.useFakeTimers();
    try {
      const onRetryConversationOpen = vi.fn();
      renderDock({ onRetryConversationOpen });
      expect(
        screen.queryByText(/waiting for the active turn to finish/i),
      ).toBeNull();
      expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_500);
      });
      expect(onRetryConversationOpen).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(9_000);
      });
      expect(onRetryConversationOpen).toHaveBeenCalledTimes(3);
      expect(
        screen.getByText(/waiting for the active turn to finish/i),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
      expect(onRetryConversationOpen).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  // A chat reopened mid-turn resolves `busy`, but its open turn is live: the
  // composer takes Steer or Queue as it does in the tab that started the turn.
  test('a live wait leaves Send enabled with no Check again', async () => {
    renderDock({
      session: buildSession({
        status: 'sending',
        conversationOpenState: busyResolution(),
      }),
    });
    await waitFor(() => expect(chatInputPropsMock.current).not.toBeNull());
    expect(chatInputPropsMock.current?.turnInFlight).toBe(true);
    expect(chatInputPropsMock.current?.disabled).toBe(false);
    expect(chatInputPropsMock.current?.allowDraftWhileDisabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });

  test('no wait notice on a writable chat', async () => {
    renderDock({ session: buildSession() });
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    await waitFor(() => expect(chatInputPropsMock.current).not.toBeNull());
    expect(chatInputPropsMock.current?.disabled).toBe(false);
  });

  test('no dead control when there is no retry handler', () => {
    renderDock({ omitRetry: true });
    expect(
      screen.getByText(/waiting for the active turn to finish/i),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });

  test('the stale wait names the way out in the composer', async () => {
    realControlsMock.enabled = true;
    renderDock();
    expect(
      await screen.findByPlaceholderText(
        'Waiting on this chat — check again above to send…',
      ),
    ).toBeTruthy();
  });

  test('the live wait queues the draft for the next turn', async () => {
    realControlsMock.enabled = true;
    renderDock({
      session: buildSession({
        status: 'sending',
        conversationOpenState: busyResolution(),
      }),
    });
    expect(
      await screen.findByRole('textbox', { name: 'Message' }),
    ).toBeTruthy();
    const send = screen.getByRole('button', { name: 'Queue for next turn' });
    expect(send.hasAttribute('disabled')).toBe(false);
    await act(async () => {
      fireEvent.click(send);
    });
    expect(handleSendMock).toHaveBeenCalledWith(
      undefined,
      undefined,
      expect.objectContaining({ queueOnBusy: true }),
    );
  });
});
