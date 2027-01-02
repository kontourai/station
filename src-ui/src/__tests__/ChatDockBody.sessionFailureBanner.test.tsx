/**
 * @vitest-environment jsdom
 *
 * archive#3213. The chat dock had NO failure surface. Its only failure
 * rendering was `turnHandlers.ts`'s append of a LIVE `runtime.error` into the
 * streaming bubble, so a user who reached an already-failed session any way
 * other than watching it die — a project deep link, a tab switch, resuming
 * from history, the project page's live-work section — got a chat pane with
 * no indication anything had gone wrong, above a composer that looked fine.
 *
 * Cold-arrival cases reproduce that missing failure surface. Composer cases
 * also exercise live delivery and terminal stream transitions.
 */

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { activeChatsStore } from '../contexts/active-chats-store';

const nativeRaceTransport = vi.hoisted(() => ({
  onMessage: null as
    | null
    | ((frame: { event: string; data: string; id?: string }) => void),
  dispatch: vi.fn(async (_input: Record<string, unknown>) => ({})),
}));
vi.mock('../lib/foregroundMessageDispatch', () => ({
  dispatchForeground: nativeRaceTransport.dispatch,
}));

const agentsMock = vi.hoisted(() => ({ current: [] as any[] }));
const transcriptMock = vi.hoisted(() => ({
  events: [] as any[],
  enabled: false,
  settled: true,
  messages: [] as any[],
  error: null as Error | null,
}));
const chatInputPropsMock = vi.hoisted(() => ({
  current: null as Record<string, any> | null,
}));
const queuedMessagesPropsMock = vi.hoisted(() => ({
  current: null as Record<string, any> | null,
}));
const realControlsMock = vi.hoisted(() => ({ enabled: false }));
const systemStatusMock = vi.hoisted(() => ({
  current: undefined as Record<string, unknown> | undefined,
}));
const steerOrchestrationTurnMock = vi.hoisted(() => vi.fn());
const inspectOrchestrationSteerInputMock = vi.hoisted(() => vi.fn());

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  inspectOrchestrationSteerInput: (...args: unknown[]) =>
    inspectOrchestrationSteerInputMock(...args),
  fetchSSE: (
    _url: string,
    options: {
      onMessage: (frame: { event: string; data: string; id?: string }) => void;
    },
  ) => {
    nativeRaceTransport.onMessage = options.onMessage;
    return {
      close: vi.fn(),
      signal: new AbortController().signal,
      completed: new Promise<void>(() => {}),
      retry: vi.fn(),
    };
  },
  steerOrchestrationTurn: (...args: unknown[]) =>
    steerOrchestrationTurnMock(...args),
}));

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'test', name: 'Test Station' },
    captureCredentialEvidence: () => undefined,
  }),
}));

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => agentsMock.current,
  // archive#3764: the empty-transcript filler renders `ChatEmptyState`.
  useAgentsLoaded: () => true,
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:3242' }),
  useHostRequestAuthorityScope: () => undefined,
}));

vi.mock('../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ToastContext')>()),
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('../contexts/NavigationContext', async (importOriginal) => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({ navigate: vi.fn() });
  return {
    ...(await importOriginal<typeof import('../contexts/NavigationContext')>()),
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { alias: 'operator' } }),
}));

vi.mock('../contexts/ActiveChatsContext', async () => {
  const { activeChatsStore } = await import('../contexts/active-chats-store');
  return {
    useActiveChatActions: () => ({
      removeQueuedMessage:
        activeChatsStore.removeQueuedMessage.bind(activeChatsStore),
      editQueuedMessage:
        activeChatsStore.editQueuedMessage.bind(activeChatsStore),
      reorderQueuedMessage:
        activeChatsStore.reorderQueuedMessage.bind(activeChatsStore),
      updateChat: vi.fn(),
      clearEphemeralMessages: vi.fn(),
      addEphemeralMessage: vi.fn(),
    }),
  };
});

vi.mock('../contexts/MessageContextContext', () => ({
  useMessageContextContext: () => ({ getComposedContext: () => '' }),
}));

vi.mock('../hooks/useSystemStatus', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../hooks/useSystemStatus')>();
  return {
    ...actual,
    useSystemStatus: (...args: Parameters<typeof actual.useSystemStatus>) => {
      const query = actual.useSystemStatus(...args);
      return systemStatusMock.current
        ? { ...query, data: systemStatusMock.current }
        : query;
    },
  };
});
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

/**
 * The bounded event window this pane already loads. Mocked so a test can
 * place a real `runtime.error` in it — that is the channel the shared fold
 * prefers, and the only way to prove the dock reads the fold's PREFERRED
 * source rather than just the session record it was handed.
 */
vi.mock('../hooks/orchestration/useActiveChatTranscript', () => ({
  useActiveChatTranscript: () => ({
    enabled: transcriptMock.enabled,
    messages: transcriptMock.messages,
    events: transcriptMock.events,
    hasMore: false,
    loading: false,
    // `settled` is the reader's own "has anyone looked yet". The default
    // matches the settled reader every other test in this file assumes.
    settled: transcriptMock.settled,
    upgradeRequired: false,
    error: transcriptMock.error,
    loadOlder: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
  }),
}));

/**
 * Captures the composer's real props. The composer's honesty is a claim about
 * what it is DISABLED for, which no amount of asserting on rendered text can
 * reach.
 */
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
import { ensureOrchestrationEventStream } from '../hooks/orchestration/ensureOrchestrationEventStream';
import type { ChatSession } from '../types';

const LONG_UNBREAKABLE_REASON =
  'Engine transport failed: ECONNREFUSED api.internal.example.com:8443 while resolving /Users/operator/dev/github/kontourai/station-worktrees/fix-3213-dock-failure/node_modules/.bin/claude-code-runner';

function buildChatInput() {
  return {
    quotes: [],
    quotedDraftText: '',
    removeQuote: vi.fn(),
    input: '',
    attachments: [],
    attachmentStages: [],
    textareaRef: { current: null },
    currentModel: undefined,
    canModelSelect: false,
    modelQuery: null,
    commandQuery: null,
    slashCommands: [],
    handleInputChange: vi.fn(),
    handleSend: vi.fn(async () => {}),
    handleCancel: vi.fn(),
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

/** A cold arrival: idle local tab state, no error, nothing streaming. */
function buildSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'thread-alpha',
    agentSlug: agentId('codex'),
    agentName: 'Codex',
    title: 'A session that already failed',
    source: 'manual',
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: 'idle',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [],
    orchestrationDurability: STEERING_ENGINE_DURABILITY,
    ...overrides,
  } as ChatSession;
}

function buildOrchestrationSession(overrides: Record<string, unknown> = {}) {
  return {
    threadId: 'thread-alpha',
    provider: 'codex',
    durability: STEERING_ENGINE_DURABILITY,
    status: 'failed',
    lifecycleState: 'failed',
    ...overrides,
  } as any;
}

function renderDock({
  orchestrationSession = buildOrchestrationSession(),
  session = buildSession(),
  events = [] as any[],
  read,
  onRetryOrchestrationSessions = vi.fn(),
  onNewChat,
  onRetryConversationOpen,
  loadingEscapeDelayMs = 0,
  chatInputOverrides = {},
}: {
  orchestrationSession?: any;
  session?: ChatSession;
  events?: any[];
  read?: 'pending' | 'error' | 'present' | 'absent';
  onRetryOrchestrationSessions?: () => void;
  onNewChat?: (input?: string, attachments?: unknown[]) => void;
  onRetryConversationOpen?: () => void;
  loadingEscapeDelayMs?: number;
  chatInputOverrides?: Record<string, unknown>;
} = {}) {
  const resolvedRead = read ?? (orchestrationSession ? 'present' : 'absent');
  transcriptMock.events = events;
  agentsMock.current = [{ slug: agentId('codex'), name: 'Codex' }];
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // `rerenderSession` moves the same mounted dock to another state of the
  // session (a load finishing), as the app does: the dock is not re-keyed.
  const dock = (activeSession: ChatSession) => (
    <QueryClientProvider client={queryClient}>
      <ChatDockBody
        activeSession={activeSession}
        activeOrchestrationSession={orchestrationSession}
        activeOrchestrationSessionRead={resolvedRead}
        onRetryOrchestrationSessions={onRetryOrchestrationSessions}
        onNewChat={onNewChat}
        onRetryConversationOpen={onRetryConversationOpen}
        loadingEscapeDelayMs={loadingEscapeDelayMs}
        chatFontSize={14}
        dockHeight={400}
        modelSupportsAttachments={false}
        fileAttachmentsSupported={false}
        availableModels={[]}
        chatInput={{ ...buildChatInput(), ...chatInputOverrides } as any}
      />
    </QueryClientProvider>
  );
  const view = render(dock(session));
  return Object.assign(view, {
    rerenderSession: (next: ChatSession) => view.rerender(dock(next)),
  });
}

/**
 * The open read as the server returns it, with its per-caller `callerAccess`
 * (`GET /api/conversations/:id/open`). `canContinue` is the conversation's
 * own state; `callerAccess` is what THIS caller's credential may post.
 */
function openState(
  callerAccess: { continue: boolean; startChat: boolean },
  canContinue = true,
) {
  return {
    status: 'resolved' as const,
    conversation: {
      id: 'cool',
      source: 'runtime' as const,
      agentSlug: agentId('codex'),
      title: 'Cool chat',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:01:00.000Z',
      messageCount: 2,
      mutable: false,
      answerability: { answerable: true as const },
    },
    currentSessionId: 'cool',
    transcript: {
      available: true as const,
      owner: 'runtime' as const,
      messageCount: 2,
    },
    canContinue,
    answerability: { answerable: true as const },
    recoveryActions: [] as const,
    callerAccess,
  };
}

describe('ChatDockBody failed-session banner (station#3213)', () => {
  beforeEach(() => {
    activeChatsStore.removeChat('thread-alpha');
    nativeRaceTransport.dispatch.mockClear();
    agentsMock.current = [];
    transcriptMock.events = [];
    transcriptMock.enabled = false;
    transcriptMock.settled = true;
    transcriptMock.messages = [];
    transcriptMock.error = null;
    chatInputPropsMock.current = null;
    queuedMessagesPropsMock.current = null;
    realControlsMock.enabled = false;
    systemStatusMock.current = undefined;
    steerOrchestrationTurnMock.mockReset();
    inspectOrchestrationSteerInputMock.mockReset();
    inspectOrchestrationSteerInputMock.mockResolvedValue({
      outcome: 'not-received',
    });
    steerOrchestrationTurnMock.mockResolvedValue({ outcome: 'steered' });
  });

  test('an agent warning from elsewhere stays out of a working chat', () => {
    const session = buildSession({
      provider: 'opencode',
      agentConnectionId: engineConnectionId('work'),
      model: 'zai/example',
    });
    const view = renderDock({
      session,
      orchestrationSession: buildOrchestrationSession({
        provider: 'opencode',
        lifecycleState: 'completed',
        status: 'idle',
      }),
    });
    agentsMock.current = [
      {
        slug: session.agentSlug,
        name: 'OpenCode',
        signInExpired: { engineConnectionId: 'work', reason: 'Expired' },
      },
    ];
    view.rerenderSession({
      ...session,
      messages: [{ role: 'assistant', content: 'Done.', timestamp: 1 }],
    });
    expect(screen.queryByText(/sign-in has expired/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  });

  test('dismissing one failure leaves the next incident visible', () => {
    const failed = (turnId: string) =>
      buildSession({
        status: 'error',
        model: 'codex/example',
        messages: [
          {
            role: 'user',
            content:
              '[SYSTEM_EVENT] [CHAT_ERROR:engine-turn-failed] The OpenCode turn failed: usage_limit_reached',
            turnId,
          },
        ],
      });
    const view = renderDock({
      session: failed('one'),
      orchestrationSession: null,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(
      screen.queryByText(/Provider limit reached · codex\/example/),
    ).toBeNull();
    view.rerenderSession(failed('two'));
    expect(
      screen.getByText(/Provider limit reached · codex\/example/),
    ).toBeTruthy();
  });

  /** The reported defect, exactly: nothing live, and nothing shown. */
  test('a cold arrival at an already-failed session says so', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        blockedReason: LONG_UNBREAKABLE_REASON,
      }),
    });

    const banner = await screen.findByTestId('chat-dock-session-failure');
    // #6208: the banner is the shared ErrorState, which owns the alert role.
    const alert = within(banner).getByRole('alert');
    expect(alert.classList.contains('error-state')).toBe(true);
    // Same copy shape the session detail uses for the same fact.
    expect(alert.querySelector('.empty__label')?.textContent).toBe('Failed');
    expect(alert.querySelector('.session-failure__cause')?.textContent).toBe(
      LONG_UNBREAKABLE_REASON,
    );
  });

  test('queued Steer targets the receipted current execution Session', async () => {
    activeChatsStore.initChat('thread-alpha', {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: 'Steering chat',
    });
    activeChatsStore.updateChat('thread-alpha', {
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      status: 'sending',
      queuedMessages: ['course correct'],
      queuedMessageMetadata: [{ id: 'queued-steer-id', mode: 'queue' }],
      currentSessionId: 'thread-alpha:session:child-3',
      openTurnId: 'turn-child-3',
    });
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        threadId: 'thread-alpha:session:child-3',
        status: 'running',
        lifecycleState: 'running',
      }),
      session: buildSession({
        status: 'sending',
        queuedMessages: ['course correct'],
        orchestrationProvider: 'claude',
        currentSessionId: 'thread-alpha:session:child-3',
        openTurnId: 'turn-child-3',
      }),
    });

    await waitFor(() =>
      expect(queuedMessagesPropsMock.current?.canSteer).toBe(true),
    );
    await act(async () => {
      await queuedMessagesPropsMock.current?.onSteer(
        'course correct',
        'queued-steer-id',
      );
    });

    expect(steerOrchestrationTurnMock).toHaveBeenCalledWith({
      threadId: 'thread-alpha:session:child-3',
      clientInputId: 'queued-steer-id',
      text: 'course correct',
      turnId: 'turn-child-3',
      apiBase: 'http://localhost:3242',
    });
  });

  test('a held steering retry remains available after completion and uses its original session and turn', async () => {
    const metadata = [
      {
        id: 'held-steer-id',
        mode: 'steer' as const,
        delivery: 'indeterminate' as const,
        steerThreadId: 'original-child',
        steerTurnId: 'original-turn',
      },
    ];
    activeChatsStore.initChat('thread-alpha', {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: 'Steering chat',
    });
    activeChatsStore.updateChat('thread-alpha', {
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      status: 'idle',
      queuedMessages: ['held'],
      queuedMessageMetadata: metadata,
      currentSessionId: 'new-child',
    });
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'completed',
        lifecycleState: 'completed',
      }),
      session: buildSession({
        status: 'idle',
        queuedMessages: ['held'],
        queuedMessageMetadata: metadata,
        orchestrationProvider: 'claude',
        currentSessionId: 'new-child',
      }),
    });
    await waitFor(() =>
      expect(queuedMessagesPropsMock.current?.canSteer).toBe(true),
    );
    await act(async () => {
      await queuedMessagesPropsMock.current?.onSteer('held', 'held-steer-id');
    });
    expect(steerOrchestrationTurnMock).toHaveBeenCalledWith({
      threadId: 'original-child',
      turnId: 'original-turn',
      clientInputId: 'held-steer-id',
      text: 'held',
      apiBase: 'http://localhost:3242',
    });
  });

  test.each([
    'steered',
    'indeterminate',
    'not-received',
    'old-server',
  ] as const)(
    'a mounted uncertain steering retry inspects delivery before any engine action: %s',
    async (inspection) => {
      realControlsMock.enabled = true;
      const metadata = [
        {
          id: 'held-steer-id',
          mode: 'steer' as const,
          delivery: 'indeterminate' as const,
          steerThreadId: 'original-child',
          steerTurnId: 'original-turn',
        },
      ];
      activeChatsStore.initChat('thread-alpha', {
        agentSlug: 'claude',
        agentName: 'Claude',
        title: 'Steering chat',
      });
      activeChatsStore.updateChat('thread-alpha', {
        orchestrationDurability: STEERING_ENGINE_DURABILITY,
        status: 'idle',
        queuedMessages: ['held'],
        queuedMessageMetadata: metadata,
        currentSessionId: 'new-child',
      });
      if (inspection === 'old-server')
        inspectOrchestrationSteerInputMock.mockRejectedValueOnce(
          new Error('Unknown command'),
        );
      else
        inspectOrchestrationSteerInputMock.mockResolvedValueOnce({
          outcome: inspection,
          threadId: 'original-child',
          clientInputId: 'held-steer-id',
          turnId: 'original-turn',
        });
      renderDock({
        orchestrationSession: buildOrchestrationSession({
          status: 'completed',
          lifecycleState: 'completed',
        }),
        session: buildSession({
          status: 'idle',
          queuedMessages: ['held'],
          queuedMessageMetadata: metadata,
          orchestrationProvider: 'claude',
          currentSessionId: 'new-child',
        }),
      });
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Waiting · 1',
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Retry steering' }));
      await waitFor(() =>
        expect(
          inspectOrchestrationSteerInputMock,
        ).toHaveBeenCalledExactlyOnceWith({
          threadId: 'original-child',
          turnId: 'original-turn',
          clientInputId: 'held-steer-id',
          text: 'held',
          apiBase: 'http://localhost:3242',
        }),
      );
      await waitFor(() =>
        expect(
          activeChatsStore.getSnapshot()['thread-alpha'].queueSendNowPending,
        ).toBe(false),
      );
      if (inspection === 'not-received') {
        expect(steerOrchestrationTurnMock).toHaveBeenCalledExactlyOnceWith({
          threadId: 'original-child',
          turnId: 'original-turn',
          clientInputId: 'held-steer-id',
          text: 'held',
          apiBase: 'http://localhost:3242',
        });
      } else expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
      expect(
        activeChatsStore.getSnapshot()['thread-alpha'].queuedMessages,
      ).toEqual(
        inspection === 'steered' || inspection === 'not-received'
          ? []
          : ['held'],
      );
    },
  );

  test('a mounted queued steer cannot affect the engine when saving its delivery marker fails', async () => {
    realControlsMock.enabled = true;
    const metadata = [{ id: 'queued-protected-id', mode: 'queue' as const }];
    activeChatsStore.initChat('thread-alpha', {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: 'Steering chat',
    });
    activeChatsStore.updateChat('thread-alpha', {
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      status: 'sending',
      conversationId: 'confirmed-conversation',
      currentSessionId: 'original-child',
      openTurnId: 'original-turn',
      queuedMessages: ['held'],
      queuedMessageMetadata: metadata,
    });
    activeChatsStore.flushPendingSave();
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'running',
        lifecycleState: 'running',
      }),
      session: buildSession({
        status: 'sending',
        conversationId: 'confirmed-conversation',
        queuedMessages: ['held'],
        queuedMessageMetadata: metadata,
        orchestrationProvider: 'claude',
        currentSessionId: 'original-child',
        openTurnId: 'original-turn',
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Waiting · 1' }));
    const write = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });
    try {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Send as steer' }));
      });
      expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
      expect(
        activeChatsStore.getSnapshot()['thread-alpha'].queuedMessages,
      ).toEqual(['held']);
      expect(
        activeChatsStore.getSnapshot()['thread-alpha'].queuedMessageFailure
          ?.code,
      ).toBe('steering-save-failed');
    } finally {
      write.mockRestore();
    }
  });

  test('a rendered legacy row without a delivery identity never uses legacy native steering', async () => {
    realControlsMock.enabled = true;
    activeChatsStore.initChat('thread-alpha', {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: 'Steering chat',
    });
    activeChatsStore.updateChat('thread-alpha', {
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      status: 'sending',
      queuedMessages: ['legacy row'],
      currentSessionId: 'original-child',
      openTurnId: 'original-turn',
    });
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'running',
        lifecycleState: 'running',
      }),
      session: buildSession({
        status: 'sending',
        queuedMessages: ['legacy row'],
        orchestrationProvider: 'claude',
        currentSessionId: 'original-child',
        openTurnId: 'original-turn',
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Waiting · 1' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send as steer' }));
    });
    expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    expect(inspectOrchestrationSteerInputMock).not.toHaveBeenCalled();
    expect(
      activeChatsStore.getSnapshot()['thread-alpha'].queuedMessages,
    ).toEqual(['legacy row']);
  });

  test('an inspection can confirm a held delivery despite unavailable storage and never invokes the engine again', async () => {
    const metadata = [
      {
        id: 'held-steer-id',
        mode: 'steer' as const,
        delivery: 'indeterminate' as const,
        steerThreadId: 'original-child',
      },
    ];
    activeChatsStore.initChat('thread-alpha', {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: 'Steering chat',
    });
    activeChatsStore.updateChat('thread-alpha', {
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      status: 'sending',
      queuedMessages: ['held'],
      queuedMessageMetadata: metadata,
      currentSessionId: 'new-child',
      openTurnId: 'new-turn',
    });
    inspectOrchestrationSteerInputMock.mockResolvedValueOnce({
      outcome: 'steered',
      threadId: 'original-child',
      turnId: 'original-turn',
    });
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'running',
        lifecycleState: 'running',
      }),
      session: buildSession({
        status: 'sending',
        queuedMessages: ['held'],
        queuedMessageMetadata: metadata,
        orchestrationProvider: 'claude',
        currentSessionId: 'new-child',
        openTurnId: 'new-turn',
      }),
    });
    await waitFor(() =>
      expect(queuedMessagesPropsMock.current?.canSteer).toBe(true),
    );
    const write = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });
    try {
      let confirmed: unknown;
      await act(async () => {
        confirmed = await queuedMessagesPropsMock.current?.onSteer(
          'held',
          'held-steer-id',
        );
      });
      expect(confirmed).toBe(true);
      expect(
        inspectOrchestrationSteerInputMock,
      ).toHaveBeenCalledExactlyOnceWith({
        threadId: 'original-child',
        turnId: undefined,
        clientInputId: 'held-steer-id',
        text: 'held',
        apiBase: 'http://localhost:3242',
      });
      expect(steerOrchestrationTurnMock).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  test('a native acknowledgement retires B before a terminal SSE microtask can drain A', async () => {
    realControlsMock.enabled = true;
    const metadata = [
      { id: 'a-race-id', mode: 'queue' as const },
      { id: 'b-race-id', mode: 'queue' as const },
    ];
    activeChatsStore.initChat('thread-alpha', {
      agentSlug: 'claude',
      agentName: 'Claude',
      title: 'Steering race',
      conversationId: 'race-conversation',
    });
    activeChatsStore.updateChat('thread-alpha', {
      orchestrationDurability: STEERING_ENGINE_DURABILITY,
      status: 'sending',
      currentSessionId: 'race-child',
      openTurnId: 'race-turn',
      conversationOpenPending: false,
      queuedMessages: ['ordinary A', 'confirmed B'],
      queuedMessageMetadata: metadata,
      conversationActivity: {
        conversationId: 'race-conversation',
        asOfSequence: 1,
        openTurn: {
          threadId: 'race-child',
          turnId: 'race-turn',
          startedAt: '2026-10-02T18:00:00.000Z',
        },
      },
    });
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'running',
        lifecycleState: 'running',
      }),
      session: buildSession({
        status: 'sending',
        conversationId: 'race-conversation',
        currentSessionId: 'race-child',
        openTurnId: 'race-turn',
        queuedMessages: ['ordinary A', 'confirmed B'],
        queuedMessageMetadata: metadata,
        orchestrationProvider: 'claude',
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Waiting · 2' }));
    ensureOrchestrationEventStream('http://localhost:3242');
    expect(nativeRaceTransport.onMessage).not.toBeNull();
    vi.useFakeTimers();
    let locked = false;
    let delivered = false;
    const unsubscribe = activeChatsStore.subscribe(() => {
      const state = activeChatsStore.getSnapshot()['thread-alpha'];
      if (state?.queueSendNowPending) locked = true;
      if (locked && !state?.queueSendNowPending && !delivered) {
        delivered = true;
        void Promise.resolve().then(() =>
          nativeRaceTransport.onMessage?.({
            event: SERVER_EVENTS.ORCHESTRATION_EVENT,
            id: 'native-race-terminal',
            data: JSON.stringify({
              event: {
                eventId: 'native-race-terminal',
                provider: 'claude',
                threadId: 'race-child',
                turnId: 'race-turn',
                method: 'turn.completed',
                outputText: 'Finished',
                createdAt: '2026-10-02T18:00:10.000Z',
              },
              conversation: {
                conversationId: 'race-conversation',
                currentSessionId: 'race-child',
                activity: {
                  conversationId: 'race-conversation',
                  asOfSequence: 2,
                },
              },
            }),
          }),
        );
      }
    });
    try {
      await act(async () => {
        const queuedSteer = within(
          screen.getByRole('dialog', { name: 'Waiting messages' }),
        )
          .getByRole('button', { name: 'Edit message: confirmed B' })
          .closest('fieldset');
        if (!queuedSteer)
          throw new Error('Confirmed B is missing its queue row');
        fireEvent.click(
          within(queuedSteer).getByRole('button', { name: 'Send as steer' }),
        );
      });
      expect(delivered).toBe(true);
      expect(
        activeChatsStore.getSnapshot()['thread-alpha'].queuedMessages,
      ).toEqual([]);
      expect(
        activeChatsStore.getSnapshot()['thread-alpha'].pendingQueueDispatch
          ?.content,
      ).toBe('ordinary A');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
        await vi.dynamicImportSettled();
      });
      expect(steerOrchestrationTurnMock).toHaveBeenCalledTimes(1);
      expect(nativeRaceTransport.dispatch).toHaveBeenCalledTimes(1);
      expect(nativeRaceTransport.dispatch.mock.calls[0]?.[0]).toMatchObject({
        message: 'ordinary A',
        clientTurnId: 'a-race-id',
      });
    } finally {
      unsubscribe();
      vi.useRealTimers();
    }
  });

  test('background-only work offers neither queued Steer nor turn Stop', async () => {
    realControlsMock.enabled = true;
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'running',
        lifecycleState: 'completed',
      }),
      session: buildSession({
        status: 'idle',
        queuedMessages: ['next question'],
        orchestrationProvider: 'claude',
        orchestrationStatus: 'running',
        currentSessionId: 'thread-alpha',
        conversationActivity: {
          conversationId: 'thread-alpha',
          asOfSequence: 10,
          runningChildWork: { count: 1, producers: ['engine-subagent'] },
        },
      }),
    });
    await waitFor(() => {
      expect(queuedMessagesPropsMock.current).not.toBeNull();
      expect(chatInputPropsMock.current).not.toBeNull();
    });
    expect(queuedMessagesPropsMock.current?.canSteer).toBe(false);
    expect(screen.queryByRole('button', { name: 'Steer' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Stop the current turn' }),
    ).toBeNull();
  });

  test('a failed session with nothing recorded says so, rather than showing an empty banner', () => {
    renderDock({ orchestrationSession: buildOrchestrationSession() });

    expect(
      screen.getByTestId('chat-dock-session-failure').textContent,
    ).toContain('No failure detail was recorded for this session.');
  });

  /**
   * The reuse claim, in the direction that can actually fail: a second
   * derivation reading only the session record would show the mirror here.
   * The shared fold prefers the feed's own `runtime.error`, so the dock and
   * the detail quote the same sentence for the same session.
   */
  test('the live feed`s runtime.error wins over the server-side mirror, exactly as the detail folds it', () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        blockedReason: 'a stale mirrored reason',
      }),
      events: [
        {
          sequence: 1,
          event: {
            method: 'turn.started',
            provider: 'codex',
            threadId: 'thread-alpha',
            createdAt: '2026-08-18T00:00:00.000Z',
            turnId: 'turn-1',
            prompt: 'go',
          },
        },
        {
          sequence: 2,
          event: {
            method: 'runtime.error',
            provider: 'codex',
            threadId: 'thread-alpha',
            createdAt: '2026-08-18T00:00:02.000Z',
            severity: 'error',
            message: 'ECONNREFUSED api.example.com:443',
          },
        },
      ],
    });

    const banner = screen.getByTestId('chat-dock-session-failure');
    expect(banner.textContent).toContain('ECONNREFUSED api.example.com:443');
    expect(banner.textContent).not.toContain('a stale mirrored reason');
  });

  /**
   * Composer honesty, traced rather than assumed:
   * `SESSION_LIFECYCLE_TRANSITIONS` declares `failed: ['queued', 'running']`
   * and the send path's only terminal gate rejects `completed` alone
   * (`orchestration-service.ts`'s `sendTurn` case), so sending into a failed
   * session really does try to resume it. The banner therefore says the user
   * can continue, and the composer is NOT disabled — disabling it would be a
   * second untruth in the opposite direction.
   */
  test('the banner says the session can be continued, and the composer stays usable', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        blockedReason: 'Engine crashed',
      }),
    });

    expect(
      screen.getByTestId('chat-dock-session-failure').textContent,
    ).toContain('You can send a message to try to continue this chat.');
    expect(await screen.findByTestId('chat-input-area')).toBeTruthy();
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(false),
    );
  });

  /*
   * The phone report: a failed session whose open check also failed stacked
   * the banner's "You can send a message to try to continue this chat." over
   * the recovery notice's "sending is paused". The recovery notice now owns
   * that state alone: the failure banner, with its send invitation, is not
   * rendered while the open is unproven.
   */
  test('a failed session whose open check failed never invites a send beside "Sending is paused"', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        blockedReason: 'Internal error: Cannot connect to API',
      }),
      session: buildSession({
        title: 'New chat',
        conversationId: 'cool',
        conversationOpenFailed: true,
      }),
      onNewChat: vi.fn(),
      onRetryConversationOpen: vi.fn(),
    });

    expect(await screen.findByText("Couldn't check this chat.")).toBeTruthy();
    expect(screen.queryByTestId('chat-dock-session-failure')).toBeNull();
    expect(document.body.textContent).not.toMatch(/send a message|send again/i);
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(true),
    );
  });

  /*
   * Owner direction: offer only actions this client can take, as the server
   * reports them. The open read carries `callerAccess`, computed by the same
   * HTTP gate that would refuse the post. A caller the server says may not
   * start a chat is not offered "Start new chat". Retry re-reads the open,
   * which this caller is already making, so it stays.
   */
  test('a caller the server says may not start a chat is not offered one', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        blockedReason: 'Engine crashed',
      }),
      session: buildSession({
        conversationId: 'cool',
        // The latest re-read failed over an earlier answer that carried the
        // caller's access: the failure is current, the access still stands.
        conversationOpenFailed: true,
        conversationOpenState: openState({ continue: false, startChat: false }),
      }),
      onNewChat: vi.fn(),
      onRetryConversationOpen: vi.fn(),
    });

    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start new chat' })).toBeNull();
  });

  test('a caller the server says may not continue is offered no send: composer disabled with its reason, no invitation', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        blockedReason: 'Engine crashed',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenState: openState({ continue: false, startChat: false }),
      }),
    });
    // The conversation itself is writable; only this caller may not post,
    // so Send would 403. It is disabled, and the composer says why.
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(true),
    );
    expect(chatInputPropsMock.current?.sendBlockedReason).toBe(
      "You can read this chat but can't send to it.",
    );
    // No "Write a message" placeholder on a composer that cannot send.
    expect(chatInputPropsMock.current?.sendRefused).toBe(true);
    expect(
      screen.getByTestId('chat-dock-session-failure').textContent,
    ).not.toMatch(/send a message|send again/i);
  });

  test('a busy wait keeps a draft open only for a caller who may send later', async () => {
    const busy = {
      ...openState({ continue: false, startChat: false }, false),
      continuationPending: true,
    };
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenState: busy,
      }),
    });
    await screen.findByTestId('chat-input-area');
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(true),
    );
    expect(chatInputPropsMock.current?.allowDraftWhileDisabled).toBe(false);
  });

  test('a busy wait still keeps the draft open for a caller who may send', async () => {
    // Mirror, so a draft withheld from everyone fails.
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenState: {
          ...openState({ continue: true, startChat: true }, false),
          continuationPending: true,
        },
      }),
    });
    await screen.findByTestId('chat-input-area');
    await waitFor(() =>
      expect(chatInputPropsMock.current?.allowDraftWhileDisabled).toBe(true),
    );
  });

  test('an empty chat invites no typing for a caller who may not send', async () => {
    renderDock({
      orchestrationSession: null,
      read: 'absent',
      session: buildSession({
        conversationId: 'cool',
        messages: [],
        conversationOpenState: openState({ continue: false, startChat: false }),
      }),
    });
    expect(await screen.findByText('This chat is empty')).toBeTruthy();
    expect(screen.queryByText(/Write a message below/)).toBeNull();
  });

  test('an empty chat still invites typing when the caller may send', async () => {
    // Mirror, so an invitation dropped unconditionally fails.
    renderDock({
      orchestrationSession: null,
      read: 'absent',
      session: buildSession({
        conversationId: 'cool',
        messages: [],
        conversationOpenState: openState({ continue: true, startChat: true }),
      }),
    });
    expect(await screen.findByText(/Write a message below/)).toBeTruthy();
  });

  test.each([
    [false, undefined],
    [true, 'function'],
  ] as const)(
    'every new-chat offer follows callerAccess.startChat (startChat=%s)',
    async (startChat, expected) => {
      renderDock({
        orchestrationSession: buildOrchestrationSession({
          blockedReason: 'Engine crashed',
        }),
        session: buildSession({
          conversationId: 'cool',
          conversationOpenState: openState({ continue: true, startChat }),
        }),
        onNewChat: vi.fn(),
      });
      await screen.findByTestId('chat-input-area');
      // The composer's workspace-refused "Start new chat" (it posts the
      // draft to POST /api/orchestration/chat).
      expect(typeof chatInputPropsMock.current?.onStartNewChat).toBe(
        expected ?? 'undefined',
      );
    },
  );

  test.each([
    [true, false, undefined],
    [
      false,
      true,
      "This chat can only continue in its original workspace, and you can't start a new chat here.",
    ],
  ] as const)(
    'a refused workspace offers Start new chat only to a caller allowed one (startChat=%s)',
    async (startChat, disabled, reason) => {
      renderDock({
        orchestrationSession: buildOrchestrationSession({
          status: 'idle',
          lifecycleState: 'idle',
        }),
        session: buildSession({
          conversationId: 'cool',
          conversationOpenState: openState({ continue: true, startChat }),
          outboundQueuedTurns: [
            {
              clientTurnId: 'turn-1',
              content: 'move this message',
              status: 'failed',
              lastError: 'Workspace refusal: worktree is gone',
            },
          ] as never,
        }),
        onNewChat: vi.fn(),
      });
      await screen.findByTestId('chat-input-area');
      await waitFor(() =>
        expect(chatInputPropsMock.current?.disabled).toBe(disabled),
      );
      // The composer's Send becomes "Start new chat" only when it is allowed.
      expect(chatInputPropsMock.current?.workspaceRefused).toBe(startChat);
      expect(chatInputPropsMock.current?.sendBlockedReason).toBe(reason);

      // The refused queued turn's own "New chat", in the real outbox rows the
      // dock hands the pending list.
      cleanup();
      render(<>{queuedMessagesPropsMock.current?.outbox?.node}</>);
      await screen.findByText('Not sent', { selector: '[role="status"]' });
      expect(screen.queryByText('Refused')).toBeNull();
      expect(Boolean(screen.queryByRole('button', { name: 'New chat' }))).toBe(
        startChat,
      );
    },
  );

  test('a read-only verdict names "start a new chat" only to a caller allowed to', async () => {
    const denied = {
      ...openState({ continue: false, startChat: false }, false),
    };
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenState: denied,
      }),
      onNewChat: vi.fn(),
      onRetryConversationOpen: vi.fn(),
    });
    await waitFor(() =>
      expect(chatInputPropsMock.current?.sendBlockedReason).toBe(
        'This conversation is available read-only. Retry resolution to check again.',
      ),
    );
  });

  test('a caller the server says may continue keeps the send invitation', () => {
    // Mirror of the case above, so a note dropped unconditionally fails.
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        blockedReason: 'Engine crashed',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenState: openState({ continue: true, startChat: true }),
      }),
    });
    expect(
      screen.getByTestId('chat-dock-session-failure').textContent,
    ).toContain('You can send a message to try to continue this chat.');
  });

  test('a caller the server says may start a chat keeps Start new chat', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        blockedReason: 'Engine crashed',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenFailed: true,
        conversationOpenState: openState({ continue: false, startChat: true }),
      }),
      onNewChat: vi.fn(),
      onRetryConversationOpen: vi.fn(),
    });

    expect(
      await screen.findByRole('button', { name: 'Start new chat' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  test('a running session gets no banner and no continuation claim', () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        lifecycleState: 'running',
        status: 'running',
        blockedReason: 'an old reason from an earlier failure',
      }),
    });

    expect(screen.queryByTestId('chat-dock-session-failure')).toBeNull();
    expect(document.body.textContent).not.toContain(
      'an old reason from an earlier failure',
    );
  });

  /**
   * A chat the serving Station has no session for — a chat before its first
   * send, or the direct `/chat` path. Nothing is known about a failure here,
   * and the honest render of that is silence, not a fabricated one.
   */
  test('a chat with no server session record renders no banner', async () => {
    renderDock({ orchestrationSession: null });

    expect(screen.queryByTestId('chat-dock-session-failure')).toBeNull();
    expect(await screen.findByTestId('chat-input-area')).toBeTruthy();
  });

  // The "Stopped." copy itself is owned by describeStopTurnOutcome's table in
  // useActiveChatSessionMessaging.test.ts; this pins what the dock withholds.
  test('a requested stop shows no missing-record banner, failure state, Retry, or null diagnostic (#898)', () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'ready',
        lifecycleState: 'canceled',
        terminalAttribution: {
          kind: 'requested_stop',
          detail: 'Stopped by request.',
        },
      }),
      session: buildSession({
        orchestrationSessionStarted: true,
        orchestrationStatus: 'aborted',
      }),
    });

    expect(
      document.querySelector('.chat-dock__session-record-missing'),
    ).toBeNull();
    expect(screen.queryByTestId('chat-dock-session-failure')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(document.body.textContent).not.toContain('stop_reason=null');
  });

  test('names a missing record after Station had already recorded the session start', () => {
    renderDock({
      orchestrationSession: null,
      session: buildSession({
        orchestrationSessionStarted: true,
        messages: [{ role: 'user', content: 'finish the release notes' }],
      }),
    });

    const alert = document.querySelector('.chat-dock__session-record-missing')!;
    // The shared error state, a direct child of the dock body like the
    // failed-read notices beside it: not a hand-rolled alert box.
    expect(alert.matches('.error-state[role="alert"]')).toBe(true);
    expect(
      document.querySelector('.session-history-error[role="alert"]'),
    ).toBeNull();
    expect(alert.textContent).toContain('Session record missing.');
    expect(alert.textContent).toContain(
      'Last known turn: finish the release notes',
    );
    // The recorded text keeps its wrap-and-scroll bound.
    expect(
      alert.querySelector('.session-history-error__detail')?.textContent,
    ).toBe('Last known turn: finish the release notes');
  });

  // `orchestrationSessionStarted` IS rehydrated from
  // storage, and the sessions query's `data` defaults to `[]` until it
  // resolves — so a healthy session claimed "Session record missing" on EVERY
  // reload for about a second. Absence is only established once the read has
  // succeeded.
  test('says nothing about a missing record while the session read is still pending', () => {
    renderDock({
      orchestrationSession: null,
      read: 'pending',
      session: buildSession({ orchestrationSessionStarted: true }),
    });

    expect(
      document.querySelector('.chat-dock__session-record-missing'),
    ).toBeNull();
    expect(
      screen.getByRole('status', { name: "Reading this chat's record" }),
    ).toBeTruthy();
  });

  // A brand-new chat is not in the session list until that list is read
  // again, which can take seconds on a phone. Its first messages are already
  // on screen by then, and a placeholder row sat above them for the whole
  // read.
  test('a pending session read draws no placeholder above messages already on screen', async () => {
    transcriptMock.enabled = true;
    transcriptMock.messages = [
      { role: 'user', content: 'first message', timestamp: 1 },
      { role: 'assistant', content: 'first answer', timestamp: 2 },
    ];
    renderDock({
      orchestrationSession: null,
      read: 'pending',
      session: buildSession({
        conversationId: 'cool',
        orchestrationSessionStarted: true,
        messages: [],
      }),
    });

    expect(await screen.findByText('first answer')).toBeTruthy();
    expect(
      screen
        .getByRole('status', { name: "Reading this chat's record" })
        .classList.contains('sr-only'),
    ).toBe(true);
    expect(document.querySelector('.skeleton-list')).toBeNull();
  });

  // An existing chat's first load: the loading stage is the one wait shown.
  test('a pending session read adds no second placeholder to a first load', () => {
    transcriptMock.enabled = true;
    transcriptMock.settled = false;
    renderDock({
      orchestrationSession: null,
      read: 'pending',
      session: buildSession({
        conversationId: 'cool',
        orchestrationSessionStarted: true,
        messages: [],
      }),
    });

    expect(screen.getByLabelText('Loading chat')).toBeTruthy();
    const recordRead = screen.getByRole('status', {
      name: "Reading this chat's record",
    });
    expect(recordRead.classList.contains('sr-only')).toBe(true);
    expect(recordRead.classList.contains('skeleton-list')).toBe(false);
  });

  test('reports a failed session read as a failed read, with a retry', () => {
    const onRetryOrchestrationSessions = vi.fn();
    renderDock({
      orchestrationSession: null,
      read: 'error',
      session: buildSession({ orchestrationSessionStarted: true }),
      onRetryOrchestrationSessions,
    });

    expect(
      document.querySelector('.chat-dock__session-record-missing'),
    ).toBeNull();
    expect(
      screen.getByText("Could not read this Station's chat records"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetryOrchestrationSessions).toHaveBeenCalledTimes(1);
  });

  // The transcript is empty exactly when this state is reachable (a cold
  // reload), so the last-known turn needs a source that survives one.
  test('falls back to the last message this client sent when the transcript is empty', () => {
    renderDock({
      orchestrationSession: null,
      read: 'absent',
      session: buildSession({
        orchestrationSessionStarted: true,
        messages: [],
        inputHistory: ['ship the release notes'],
      }),
    });

    expect(
      document.querySelector('.chat-dock__session-record-missing')?.textContent,
    ).toContain('Last message you sent: ship the release notes');
  });

  // #1582 E3/B6 changed what this state LOOKS like, not what it permits. The
  // composer stays disabled — a conversation whose continuation is unproven
  // must not be written to — but a reload is the ordinary path, not a failure,
  // so it may not claim one.
  test('#749 keeps the composer disabled while a reloaded conversation is resolving', async () => {
    renderDock({
      session: buildSession({
        conversationId: 'cool',
        conversationOpenPending: true,
      }),
    });

    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(true),
    );
    // The wait is announced by the repo's skeleton vocabulary, not a bespoke
    // sentence, and not by `role="alert"` — `role`/tone are what made this
    // ordinary phase read as a failure.
    const notice = await screen.findByLabelText('Loading chat');
    expect(notice.getAttribute('role')).toBe('status');
    expect(notice.getAttribute('aria-busy')).toBe('true');
    // The conversation-open banner specifically: this suite's default session
    // has already failed, so it carries its own (correct) alert.
    expect(screen.queryByText(/is read-only/)).toBeNull();
  });

  // A reload with the transcript already read: the open read's wait is shown
  // by the composer and announced as text, with no panel under the rows.
  test('a resolving reload over a displayed transcript says so without drawing a panel', async () => {
    transcriptMock.messages = [
      { role: 'user', content: 'earlier question', timestamp: 1 },
      { role: 'assistant', content: 'earlier answer', timestamp: 2 },
    ];
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenPending: true,
      }),
      // An ordinary load, still inside the delay before the long-wait copy.
      loadingEscapeDelayMs: 60_000,
    });
    await waitFor(() =>
      expect(chatInputPropsMock.current?.loadingConversation).toBe(true),
    );
    const announcement = screen.getByTestId('chat-dock-loading-announcement');
    expect(announcement.textContent, 'the wait is announced').toBe(
      'Opening conversation',
    );
    expect(announcement.getAttribute('role')).toBe('status');
    // ...and not drawn: no visible panel under the rows.
    expect(announcement.classList.contains('sr-only')).toBe(true);
    expect(document.querySelector('.skeleton-block')).toBeNull();
    // No status region nests another.
    for (const region of screen.getAllByRole('status'))
      expect(region.querySelector('[role="status"]')).toBeNull();
  });

  // Rows a failed read dropped stay dropped: Retry (or any reload) must not
  // redraw the last kept copy while it reads, with approval answers live.
  test('rows dropped by a failed read do not come back while Retry reads', async () => {
    transcriptMock.enabled = true;
    transcriptMock.messages = [
      { role: 'user', content: 'earlier question', timestamp: 1 },
      { role: 'assistant', content: 'earlier answer', timestamp: 2 },
    ];
    const session = buildSession({ conversationId: 'cool', messages: [] });
    const view = renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session,
    });
    expect(await screen.findByText('earlier answer')).toBeTruthy();
    // The re-read fails and the reader drops the rows.
    transcriptMock.messages = [];
    transcriptMock.error = new Error('history read failed');
    view.rerenderSession({ ...session });
    await waitFor(() =>
      expect(screen.queryByText('earlier answer')).toBeNull(),
    );
    // Retry: the reader is reading again, with no rows yet.
    transcriptMock.error = null;
    transcriptMock.settled = false;
    view.rerenderSession({ ...session });
    await act(async () => {});
    expect(screen.queryByText('earlier answer')).toBeNull();
  });

  /*
   * Screen readers announce a change to a live region that already exists. A
   * region inserted together with its words (or naming the wait only in
   * `aria-label`) is mostly not read, so "Loading chat" was never heard.
   */
  test('the loading announcement is written into a live region that already existed', async () => {
    const insertedText: Node[] = [];
    let announcer: Element | null = null;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (
          record.type === 'childList' &&
          record.target instanceof Element &&
          record.target.matches(
            '[data-testid="chat-dock-loading-announcement"]',
          )
        )
          insertedText.push(...record.addedNodes);
        if (record.type === 'characterData') {
          const parent = record.target.parentElement;
          if (parent?.matches('[data-testid="chat-dock-loading-announcement"]'))
            insertedText.push(record.target);
        }
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    try {
      renderDock({
        orchestrationSession: buildOrchestrationSession({
          status: 'idle',
          lifecycleState: 'idle',
        }),
        session: buildSession({
          conversationId: 'cool',
          conversationOpenPending: true,
          messages: [],
        }),
        loadingEscapeDelayMs: 60_000,
      });
      announcer = screen.getByTestId('chat-dock-loading-announcement');
      await waitFor(() =>
        expect(announcer!.textContent).toBe('Opening conversation'),
      );
      // Flush the observer's queued records.
      for (const record of observer.takeRecords()) {
        if (record.target === announcer)
          insertedText.push(...record.addedNodes);
      }
    } finally {
      observer.disconnect();
    }
    expect(announcer!.getAttribute('role')).toBe('status');
    expect(announcer!.getAttribute('aria-live')).toBe('polite');
    expect(announcer!.getAttribute('aria-atomic')).toBe('true');
    // The words arrived as a change INSIDE the mounted region, not with it.
    expect(
      insertedText.map((node) => node.textContent),
      'text added to the already-mounted region',
    ).toContain('Opening conversation');
  });

  test('the loading announcement says the wait once, adds the long-wait words, then goes quiet', () => {
    vi.useFakeTimers();
    try {
      const loading = buildSession({
        conversationId: 'cool',
        conversationOpenPending: true,
        messages: [],
      });
      const view = renderDock({
        orchestrationSession: buildOrchestrationSession({
          status: 'idle',
          lifecycleState: 'idle',
        }),
        session: loading,
        onNewChat: vi.fn(),
        loadingEscapeDelayMs: 1_500,
      });
      const announcer = screen.getByTestId('chat-dock-loading-announcement');
      expect(announcer.textContent).toBe('Opening conversation');

      // A re-render with nothing new to say writes nothing into the region.
      const writes: MutationRecord[] = [];
      const observer = new MutationObserver((records) =>
        writes.push(...records),
      );
      observer.observe(announcer, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      view.rerenderSession({ ...loading });
      view.rerenderSession({ ...loading });
      writes.push(...observer.takeRecords());
      expect(writes, 'no announcement on an unchanged re-render').toEqual([]);

      act(() => {
        vi.advanceTimersByTime(1_500);
      });
      expect(screen.getByTestId('chat-dock-loading-announcement')).toBe(
        announcer,
      );
      expect(announcer.textContent).toBe(
        'Taking longer than usual. Waiting on Station.',
      );
      // The visible copy of those words is not a second live region.
      const visible = screen
        .getAllByText('Taking longer than usual. Waiting on Station.')
        .filter((node) => node !== announcer);
      expect(visible).toHaveLength(1);
      // It sits in the filler's status region, so it is hidden from the
      // accessibility tree: the announcement region alone speaks it.
      expect(visible[0].closest('[aria-hidden="true"]')).not.toBeNull();
      // One escape, on the stage: the under-composer row does not repeat it.
      expect(document.querySelector('.session-history-controls')).toBeNull();

      // The load ends: the same region empties and says nothing more.
      view.rerenderSession({ ...loading, conversationOpenPending: false });
      act(() => {
        vi.runOnlyPendingTimers();
      });
      expect(screen.getByTestId('chat-dock-loading-announcement')).toBe(
        announcer,
      );
      expect(announcer.textContent).toBe('');
      observer.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  // The history read failing during a long load replaces the stage with the
  // failure notice (its Retry is the exit, and it announces itself as an
  // alert). The loading announcer goes quiet rather than calling a failure a
  // long wait, and no new-chat escape appears under the composer.
  test('a history failure during a long load is not announced as a long wait', async () => {
    transcriptMock.enabled = true;
    transcriptMock.settled = false;
    transcriptMock.error = new Error('history read failed');
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenPending: true,
        messages: [],
      }),
      onNewChat: vi.fn(),
    });
    expect(document.querySelector('.session-history-controls')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start new chat' })).toBeNull();
    await screen.findByRole('button', { name: 'Retry' });
    await waitFor(() =>
      expect(
        screen.getByTestId('chat-dock-loading-announcement').textContent,
      ).toBe(''),
    );
  });

  test('an empty resolving reload: the filler is one region with no skeleton region inside, and the wait is spoken by the separate announcement region', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenPending: true,
      }),
    });
    const notice = await screen.findByLabelText('Loading chat');
    // The persistent filler names the wait (it later announces the empty
    // state or notice); the skeleton inside is not a second region.
    expect(notice.classList.contains('chat-messages--empty')).toBe(true);
    expect(notice.getAttribute('role')).toBe('status');
    expect(notice.querySelector('[role="status"]')).toBeNull();
    // The pair: the words are spoken by the dock's announcement region, which
    // is not nested in the filler.
    const announcer = screen.getByTestId('chat-dock-loading-announcement');
    expect(notice.contains(announcer)).toBe(false);
    await waitFor(() => expect(announcer.textContent).not.toBe(''));
  });

  // The three simultaneous claims E3 recorded, each asserted absent by the
  // words the user actually saw.
  test('#1582 E3 a resolving reload shows one state, not three', async () => {
    renderDock({
      // A HEALTHY session reloading: E3 is about the ordinary path, so the
      // fixture must not also be a failed session (this suite's default).
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        title: 'A healthy session being reloaded',
        conversationId: 'cool',
        conversationOpenPending: true,
        messages: [],
      }),
    });

    await screen.findByLabelText('Loading chat');
    // 1. no red read-only banner — asserted on the error BOX as well as the
    //    words, because the box is what makes the state read as a failure.
    expect(screen.queryByText(/is read-only/)).toBeNull();
    expect(
      screen.queryByText('Station is resolving its current session.'),
    ).toBeNull();
    expect(document.querySelector('.session-history-error')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // 2. no empty-conversation placeholder over a transcript that has not
    //    finished loading — "Start a chat" is a claim that this chat
    //    has none, which nothing has established yet.
    expect(screen.queryByText('Start a chat')).toBeNull();
    // 3. no second sentence under the composer saying the same thing again
    expect(chatInputPropsMock.current?.sendBlockedReason).toBeUndefined();
  });

  /**
   * D3 (design round 2026-10), revised 2026-11: a slow load is not a failed
   * one, so it offers no "Start new chat" at any point. Past
   * `loadingEscapeDelayMs` the stage adds only its quieter long-wait line.
   */
  test('D3 a slow load adds a long-wait line, never a new-chat escape', () => {
    vi.useFakeTimers();
    try {
      renderDock({
        orchestrationSession: buildOrchestrationSession({
          status: 'idle',
          lifecycleState: 'idle',
        }),
        session: buildSession({
          conversationId: 'cool',
          conversationOpenPending: true,
          messages: [],
        }),
        onNewChat: vi.fn(),
        onRetryConversationOpen: vi.fn(),
        loadingEscapeDelayMs: 1_500,
      });
      expect(screen.getByLabelText('Loading chat')).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Start new chat' }),
      ).toBeNull();
      expect(
        document.querySelector('.conversation-loading__long')?.textContent,
      ).toBe('');
      act(() => {
        vi.advanceTimersByTime(1_500);
      });
      expect(
        document.querySelector('.conversation-loading__long')?.textContent,
      ).toContain('Taking longer than usual. Waiting on Station.');
      expect(
        screen.queryByRole('button', { name: 'Start new chat' }),
      ).toBeNull();
      expect(document.querySelector('.session-history-controls')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // The stage names only the read that is in flight: the open point-read
  // first, then the transcript's first read once the open has landed.
  test('the loading stage names the step the load is on', () => {
    transcriptMock.enabled = true;
    transcriptMock.settled = false;
    const view = renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenPending: true,
        messages: [],
      }),
      loadingEscapeDelayMs: 60_000,
    });
    const stage = () => document.querySelector('.conversation-loading');
    expect(stage()?.getAttribute('data-step')).toBe('opening');
    expect(stage()?.textContent).toContain('Opening conversation');
    view.rerenderSession(
      buildSession({
        conversationId: 'cool',
        conversationOpenPending: false,
        messages: [],
      }),
    );
    expect(stage()?.getAttribute('data-step')).toBe('reading');
    expect(stage()?.textContent).toContain('Loading messages');
    expect(stage()?.textContent).not.toContain('Taking longer');
  });

  // Revised 2026-11 (owner): the resolving phase keeps Send disabled for up
  // to the SDK's 30s request timeout, but the way through that wait is the
  // draft, not abandoning the chat the user opened. Retry stays absent: it
  // would re-ask a question the resolver is already asking.
  test('#1582 E3 a resolving conversation keeps the draft open instead of offering a new chat', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenPending: true,
        messages: [],
      }),
      onNewChat: vi.fn(),
      onRetryConversationOpen: vi.fn(),
    });
    await waitFor(() =>
      expect(chatInputPropsMock.current?.loadingConversation).toBe(true),
    );
    // Send stays refused while the continuation is unproven...
    expect(chatInputPropsMock.current?.disabled).toBe(true);
    // ...but the draft stays editable for the send that follows.
    expect(chatInputPropsMock.current?.allowDraftWhileDisabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Start new chat' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  // A draft hides the placeholder that named the wait, so while the open read
  // is pending Send says why it is not live; with no draft it stays quiet.
  test('a draft typed while the chat opens is told when it can send', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenPending: true,
        messages: [],
      }),
      chatInputOverrides: { input: 'typed while opening' },
    });
    await waitFor(() =>
      expect(chatInputPropsMock.current?.loadingConversation).toBe(true),
    );
    expect(chatInputPropsMock.current?.disabled).toBe(true);
    expect(chatInputPropsMock.current?.sendBlockedReason).toBe(
      'You can send once this chat opens.',
    );
  });

  // A draft typed while the chat opened must not be stranded when the open
  // fails: the recovery notice's Start new chat carries it.
  test('a failed open carries the draft into Start new chat', async () => {
    const onNewChat = vi.fn();
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenFailed: true,
        messages: [],
      }),
      onNewChat,
      onRetryConversationOpen: vi.fn(),
      chatInputOverrides: { input: 'typed while opening' },
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Start new chat' }),
    );
    expect(onNewChat).toHaveBeenCalledWith('typed while opening', undefined);
  });

  // Delta-review L1. The two states are not exclusive: a reload whose
  // point-read lands `unavailable` while the transcript's first read is still
  // in flight is BOTH read-only and loading, and both surfaces carry their own
  // "Start new chat".
  test('#1582 E3 a failed open during a transcript read offers ONE way out', async () => {
    transcriptMock.enabled = true;
    transcriptMock.settled = false;
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenFailed: true,
        orchestrationSessionStarted: true,
        messages: [],
      }),
      onNewChat: vi.fn(),
      onRetryConversationOpen: vi.fn(),
    });

    expect(
      await screen.findAllByRole('button', { name: 'Start new chat' }),
    ).toHaveLength(1);
    // ...and it is the recovery notice's, which is the surface that also
    // explains WHY, and offers the Retry this state can actually use. A
    // failed open is a failed check, so it does not claim "read-only" (#2424).
    expect(screen.getByText("Couldn't check this chat.")).toBeTruthy();
    expect(screen.queryByText(/is read-only/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  test('#1582 E3 a settled conversation carries no such control', async () => {
    // The mirror: the affordance is scoped to the wait, not permanent chrome.
    transcriptMock.enabled = true;
    transcriptMock.settled = true;
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({ messages: [] }),
      onNewChat: vi.fn(),
    });

    expect(screen.queryByRole('button', { name: 'Start new chat' })).toBeNull();
  });

  // The other half of the same window, and the one that actually reproduced on
  // a live reload: the conversation-open read had already landed while the
  // TRANSCRIPT read had not, and the empty placeholder claimed the chat had no
  // messages for ~1.7s.
  test('#1582 E3 an unread transcript is not an empty conversation', async () => {
    transcriptMock.enabled = true;
    transcriptMock.settled = false;
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        title: 'A healthy session being reloaded',
        conversationId: 'cool',
        orchestrationSessionStarted: true,
        messages: [],
      }),
    });

    expect(screen.queryByText('Start a chat')).toBeNull();
    expect(await screen.findByLabelText('Loading chat')).toBeTruthy();
    // The composer is NOT disabled by a transcript read: nothing about an
    // unrendered history stops a new message, and disabling it here would be a
    // new refusal wearing the fix's name.
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(false),
    );
  });

  test('#1582 E3 a settled empty transcript still says the chat is empty', async () => {
    transcriptMock.enabled = true;
    transcriptMock.settled = true;
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        title: 'A genuinely empty chat',
        orchestrationSessionStarted: true,
        messages: [],
      }),
    });

    expect(await screen.findByText('Start a chat')).toBeTruthy();
    expect(screen.queryByLabelText('Loading chat')).toBeNull();
  });

  // The mirror: once the read lands on a genuine verdict the error chrome is
  // exactly what must appear. Without this, suppressing the banner in the
  // resolving case would be indistinguishable from suppressing it always.
  test('#1582 E3 a failed resolution gets the recovery notice over a quiet filler, without a read-only verdict (#2424)', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        title: 'A healthy session being reloaded',
        conversationId: 'cool',
        conversationOpenFailed: true,
        messages: [],
      }),
    });

    expect(await screen.findByText("Couldn't check this chat.")).toBeTruthy();
    expect(screen.queryByText(/is read-only/)).toBeNull();
    expect(screen.queryByLabelText('Loading chat')).toBeNull();
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(true),
    );
    // The notice carries the explanation and the Retry; the composer does not
    // repeat it, and above all does not call the chat read-only.
    expect(chatInputPropsMock.current?.sendBlockedReason).toBeUndefined();
    // Nothing invites a message while sending is paused, and the filler that
    // pins the composer to the bottom stays.
    expect(screen.queryByText('Start a chat')).toBeNull();
    expect(screen.queryByText(/Write a message below/)).toBeNull();
    expect(screen.queryByText(/to see available commands/)).toBeNull();
    expect(document.querySelector('.chat-messages--empty')).toBeTruthy();
  });

  test('a recovered open brings the empty-chat invitation back', async () => {
    const onRetryConversationOpen = vi.fn();
    const base = { conversationId: 'cool', messages: [] };
    const { rerenderSession } = renderDock({
      orchestrationSession: null,
      read: 'absent',
      session: buildSession({ ...base, conversationOpenFailed: true }),
      onRetryConversationOpen,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(onRetryConversationOpen).toHaveBeenCalledOnce();
    expect(screen.queryByText('Start a chat')).toBeNull();

    // The re-read in flight is a wait, not yet an empty chat.
    rerenderSession(buildSession({ ...base, conversationOpenPending: true }));
    expect(await screen.findByLabelText('Loading chat')).toBeTruthy();
    expect(screen.queryByText('Start a chat')).toBeNull();

    rerenderSession(
      buildSession({
        ...base,
        conversationOpenState: openState({ continue: true, startChat: true }),
      }),
    );
    expect(await screen.findByText('Start a chat')).toBeTruthy();
    expect(screen.queryByText("Couldn't check this chat.")).toBeNull();
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(false),
    );
  });

  test('a failed open keeps the messages already on screen', async () => {
    transcriptMock.enabled = true;
    transcriptMock.messages = [
      { role: 'user', content: 'first message', timestamp: 1 },
      { role: 'assistant', content: 'first answer', timestamp: 2 },
    ];
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        conversationId: 'cool',
        conversationOpenFailed: true,
        orchestrationSessionStarted: true,
        messages: [],
      }),
    });

    expect(await screen.findByText("Couldn't check this chat.")).toBeTruthy();
    expect(await screen.findByText('first answer')).toBeTruthy();
    expect(document.querySelector('.chat-messages--empty')).toBeNull();
  });

  test('a failed open keeps the way to connect a model', async () => {
    systemStatusMock.current = {
      prerequisites: [],
      acp: { connected: false, connections: [] },
      providers: {
        configuredChatReady: false,
        configured: [],
        detected: { ollama: false, bedrock: false },
      },
      clis: {},
      recommendation: { code: 'unconfigured' },
      ready: false,
    };
    renderDock({
      orchestrationSession: null,
      read: 'absent',
      session: buildSession({
        conversationId: 'cool',
        conversationOpenFailed: true,
        messages: [],
      }),
    });

    expect(await screen.findByText("Couldn't check this chat.")).toBeTruthy();
    expect(screen.getByText('Connect a model to start chatting')).toBeTruthy();
    expect(screen.queryByText('Start a chat')).toBeNull();
  });

  test('#749 transport failure stays fail-closed (unverified, #2424) and exposes recovery actions', async () => {
    const onRetryConversationOpen = vi.fn();
    const onNewChat = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatDockBody
          activeSession={buildSession({
            conversationId: 'cool',
            conversationOpenFailed: true,
          })}
          chatFontSize={14}
          dockHeight={400}
          modelSupportsAttachments={false}
          fileAttachmentsSupported={false}
          availableModels={[]}
          chatInput={buildChatInput() as any}
          onRetryConversationOpen={onRetryConversationOpen}
          onNewChat={onNewChat}
        />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(true),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Start new chat' }),
    );
    expect(onRetryConversationOpen).toHaveBeenCalledOnce();
    expect(onNewChat).toHaveBeenCalledOnce();
  });

  // A re-read that fails after an earlier one succeeded leaves the earlier
  // resolution on the chat. The failure is what is current, and it is not a
  // verdict — the stale `resolved` must not turn it into "read-only".
  test('#2424 a failed re-read over a stale resolution is not a read-only verdict', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        title: 'Rechecked chat',
        conversationId: 'cool',
        conversationOpenFailed: true,
        conversationOpenState: {
          status: 'resolved',
          conversation: {
            id: 'cool',
            source: 'runtime',
            agentSlug: agentId('codex'),
            title: 'Rechecked chat',
            createdAt: '2026-08-01T00:00:00.000Z',
            updatedAt: '2026-08-01T00:01:00.000Z',
            messageCount: 2,
            mutable: false,
            answerability: { answerable: true },
          },
          currentSessionId: 'cool',
          transcript: { available: true, owner: 'runtime', messageCount: 2 },
          canContinue: true,
          answerability: { answerable: true },
          recoveryActions: [],
        },
      }),
    });

    expect(await screen.findByText("Couldn't check this chat.")).toBeTruthy();
    expect(screen.queryByText(/is read-only/)).toBeNull();
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(true),
    );
  });

  test('#2424 a continuation the server denied still reads as read-only', async () => {
    renderDock({
      orchestrationSession: buildOrchestrationSession({
        status: 'idle',
        lifecycleState: 'idle',
      }),
      session: buildSession({
        title: 'Denied chat',
        conversationId: 'cool',
        conversationOpenState: {
          status: 'resolved',
          conversation: {
            id: 'cool',
            source: 'runtime',
            agentSlug: agentId('codex'),
            title: 'Denied chat',
            createdAt: '2026-08-01T00:00:00.000Z',
            updatedAt: '2026-08-01T00:01:00.000Z',
            messageCount: 2,
            mutable: false,
            answerability: { answerable: true },
          },
          currentSessionId: 'cool',
          transcript: { available: true, owner: 'runtime', messageCount: 2 },
          canContinue: false,
          answerability: { answerable: true },
          recoveryActions: [],
        },
      }),
    });

    expect(await screen.findByText('This chat is read-only.')).toBeTruthy();
    expect(screen.queryByText(/couldn't confirm/)).toBeNull();
  });

  test('#749 respects canContinue rather than Agent availability', async () => {
    const base = {
      status: 'resolved' as const,
      conversation: {
        id: 'cool',
        source: 'runtime' as const,
        agentSlug: agentId('codex'),
        title: 'Cool',
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-01T00:01:00.000Z',
        messageCount: 2,
        mutable: false,
        answerability: { answerable: true as const },
      },
      currentSessionId: 'cool:child:2',
      transcript: {
        available: true as const,
        owner: 'runtime' as const,
        messageCount: 2,
      },
      answerability: { answerable: true as const },
      recoveryActions: [] as const,
    };
    const { rerender } = renderDock({
      orchestrationSession: null,
      read: 'absent',
      session: buildSession({
        currentSessionId: base.currentSessionId,
        orchestrationSessionStarted: true,
        conversationOpenState: { ...base, canContinue: false },
      }),
    });
    expect(
      document.querySelector('.chat-dock__session-record-missing'),
    ).toBeNull();
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(true),
    );
    // #2424 mirror: a continuation the server DENIED is a derived verdict, and
    // is the case that keeps the read-only wording.
    expect(chatInputPropsMock.current?.sendBlockedReason).toBe(
      'This conversation is available read-only. Retry resolution or start a new chat.',
    );
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ChatDockBody
          {...({
            activeSession: buildSession({
              conversationOpenState: { ...base, canContinue: true },
            }),
            chatFontSize: 14,
            dockHeight: 400,
            modelSupportsAttachments: false,
            fileAttachmentsSupported: false,
            availableModels: [],
            chatInput: buildChatInput(),
          } as any)}
        />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(false),
    );
  });

  test('allows a draft during an authorized active-turn continuation wait', async () => {
    renderDock({
      session: buildSession({
        conversationOpenState: {
          status: 'resolved',
          canContinue: false,
          continuationPending: true,
        } as ChatSession['conversationOpenState'],
      }),
    });
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(true),
    );
    expect(chatInputPropsMock.current?.allowDraftWhileDisabled).toBe(true);
  });

  // #834: the exact open resolution the server now returns for a STOPPED
  // conversation — continuable through the successor reserve, while the
  // current child's answerability decoration stays `past_resume` (the steady
  // state of every stopped, unloaded session). The composer must key on the
  // server's continuation decision, not re-derive one from answerability.
  test('#834 re-enables the composer for a stopped conversation resolved continuable', async () => {
    const stoppedAnswerability = {
      answerable: false as const,
      qualification: 'past_resume' as const,
      observedBy: 'chat-dock-body-test',
      observedAt: '2026-08-29T00:02:00.000Z',
    };
    renderDock({
      session: buildSession({
        conversationOpenState: {
          status: 'resolved' as const,
          conversation: {
            id: 'stopped',
            source: 'runtime' as const,
            agentSlug: agentId('codex'),
            title: 'Stopped then continued',
            createdAt: '2026-08-01T00:00:00.000Z',
            updatedAt: '2026-08-01T00:01:00.000Z',
            messageCount: 4,
            mutable: false,
            answerability: stoppedAnswerability,
          },
          currentSessionId: 'stopped:session:child-1',
          transcript: {
            available: true as const,
            owner: 'runtime' as const,
            messageCount: 4,
          },
          canContinue: true,
          answerability: stoppedAnswerability,
          recoveryActions: [] as const,
        },
      }),
    });
    await waitFor(() =>
      expect(chatInputPropsMock.current?.disabled).toBe(false),
    );
  });
});
