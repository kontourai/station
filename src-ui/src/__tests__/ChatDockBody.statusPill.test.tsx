import { useChatStatusPill } from '../components/chat-dock/useChatStatusPill';
/**
 * @vitest-environment jsdom
 *
 * The chat pane's composer status pill, at the pane (ChatDockBody): a live
 * chat presents approval, connection and turn activity in ONE composer
 * element, and none of the inline surfaces it replaced (the reconnect
 * banner above the composer, the "Awaiting tool approval" row, the typing
 * dots) render beside it. A replay keeps its inline rows.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  fetchSessionEventWindowCapability: async () => true,
  fetchOrchestrationConversationEventWindow: async (
    conversationId: string,
  ) => ({
    protocolVersion: 1,
    conversationId,
    currentSessionId: 'pill-session',
    watermark: 0,
    hasMore: false,
    events: [],
    handoffs: [],
    contextBoundaries: [],
  }),
}));

const phoneLayout = vi.hoisted(() => ({ current: false }));
vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => phoneLayout.current,
}));

const scheduled = vi.hoisted(() => ({ enabled: false }));
vi.mock('../hooks/useAgentSchedule', () => ({
  useAgentSchedule: () => ({
    schedule: {
      wakeUps: scheduled.enabled
        ? [
            {
              id: 'wake',
              dueAt: '2026-11-15T23:00:00Z',
              state: 'pending',
              note: 'Check results',
            },
          ]
        : [],
      jobProposals: [],
      automationProposals: [],
    },
    loaded: true,
    cancelWakeUp: {},
    approveWakeUp: {},
    declineWakeUp: {},
    declineProposal: {},
    approveProposal: {},
    confirmAutomationProposal: {},
    declineAutomationProposal: {},
  }),
}));

const revealRequest = vi.hoisted(() => vi.fn());
vi.mock('../components/status/approvalReveal', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../components/status/approvalReveal')
    >();
  revealRequest.mockImplementation(actual.revealApprovalCard);
  return { ...actual, revealApprovalCard: revealRequest };
});

const agentsMock = vi.hoisted(() => ({ current: [] as any[] }));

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

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

const navigateSpy = vi.hoisted(() => vi.fn());
vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({ navigate: navigateSpy });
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

vi.mock('../hooks/useToolApproval', () => ({
  useToolApproval: () => vi.fn(),
}));

vi.mock('../hooks/useActiveChatSessions', () => ({
  useSendMessage: () => vi.fn(),
}));

vi.mock('../components/chat/StreamingMessage', () => ({
  StreamingMessage: () => <div data-testid="streaming-message">Streaming</div>,
}));

vi.mock('../components/icons/UserIcon', () => ({
  UserIcon: () => <span aria-hidden="true">U</span>,
}));

vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({
    updateChat: vi.fn(),
    clearEphemeralMessages: vi.fn(),
    addEphemeralMessage: vi.fn(),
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

vi.mock('../components/chat/ChatInputArea', () => ({
  ChatInputArea: ({ activity }: { activity?: ReactNode }) => (
    <div data-testid="chat-input-area">{activity}</div>
  ),
}));

vi.mock('../components/chat/QueuedMessages', () => ({
  QueuedMessages: () => null,
}));

import { ApprovalSheetProvider } from '../components/chat/ApprovalSheetProvider';
import { ToolCallDisplay } from '../components/chat/ToolCallDisplay';
import { ChatDockBody } from '../components/chat-dock/ChatDockBody';
import {
  getApprovalClaims,
  OPEN_APPROVAL_QUEUE_EVENT,
  REVEAL_APPROVAL_EVENT,
} from '../components/status/approvalReveal';
import { activeChatsStore } from '../contexts/active-chats-store';
import { backgroundTasksStore } from '../contexts/background-tasks-store';
import { handleRequestResolvedEvent } from '../hooks/orchestration/approvalHandlers';
import { setStreamConnectionState } from '../hooks/orchestration/streamConnectionState';
import * as transcriptHook from '../hooks/orchestration/useActiveChatTranscript';
import type { ChatSession } from '../types';

function buildChatInput() {
  return {
    quotes: [],
    quotedDraftText: '',
    removeQuote: vi.fn(),
    input: '',
    attachments: [],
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

function buildSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'pill-session',
    agentSlug: agentId('codex'),
    agentName: 'Codex',
    title: 'Unavailable agent chat',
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

function renderDock(session: ChatSession, transcriptFixture?: ReactNode) {
  agentsMock.current = [
    { slug: agentId('codex'), name: 'Codex', available: true },
  ];
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const dock = (current: ChatSession) => (
    <QueryClientProvider client={queryClient}>
      {transcriptFixture}
      <ChatDockBody
        activeSession={current}
        chatFontSize={14}
        dockHeight={400}
        showStatsPanel={false}
        modelSupportsAttachments={false}
        fileAttachmentsSupported={false}
        availableModels={[]}
        chatInput={buildChatInput() as any}
        setShowStatsPanel={vi.fn()}
      />
    </QueryClientProvider>
  );
  const view = render(dock(session));
  return {
    ...view,
    update: (current: ChatSession) => view.rerender(dock(current)),
  };
}

afterEach(() => {
  scheduled.enabled = false;
  phoneLayout.current = false;
  vi.useRealTimers();
});

const pill = () => document.querySelector('[data-chat-status-pill]');

test('an armed check-back waits in Working details until the live turn ends', async () => {
  scheduled.enabled = true;
  const id = 'scheduled-conversation';
  const session = buildSession({
    conversationId: id,
    orchestrationSessionStarted: true,
    orchestrationTurnOpen: true,
    status: 'sending',
    messages: [{ role: 'user', content: 'Check again later', timestamp: 1 }],
  });
  const working = renderDock(session);
  const expand = await screen.findByRole('button', { name: 'Working' });
  expect(screen.queryByText(/Checking back at/)).toBeNull();
  fireEvent.click(expand);
  expect(await screen.findByText(/Checking back at/)).toBeTruthy();
  expect(
    screen.getByRole('button', { name: /Cancel check-back/ }),
  ).toBeTruthy();
  fireEvent.click(expand);
  expect(screen.queryByText(/Checking back at/)).toBeNull();
  working.update(buildSession({ conversationId: id }));
  const waiting = await screen.findByRole('button', { name: /^Waiting/ });
  expect(waiting.textContent).toContain('Waiting');
  expect(
    waiting.querySelector('.chat-status-pill__clock')?.textContent,
  ).toBeTruthy();
  fireEvent.click(waiting);
  expect(await screen.findByText(/Checking back at/)).toBeTruthy();
});

describe('ChatDockBody composer status pill', () => {
  test('after Codex closes a call the composer targets only the remaining request, then clears', async () => {
    const threadId = 'pill-codex';
    activeChatsStore.initChat(threadId);
    try {
      activeChatsStore.updateChat(threadId, {
        pendingApprovals: ['activity', 'other'],
        pendingApprovalTurnIds: { activity: 'turn' },
      });
      const session = () =>
        buildSession({
          id: threadId,
          pendingApprovals:
            activeChatsStore.getSnapshot()[threadId].pendingApprovals,
        });
      const dock = renderDock(session());
      const cancel = (requestId: string) => {
        handleRequestResolvedEvent({
          provider: 'codex',
          threadId,
          createdAt: '2026-12-10T00:00:00.000Z',
          method: 'request.resolved',
          requestId,
          status: 'cancelled',
          response: { reason: 'closed-by-engine' },
        });
        dock.update(session());
      };
      await waitFor(() =>
        expect(pill()?.getAttribute('data-chat-status-pill')).toBe('approval'),
      );
      cancel('activity');
      revealRequest.mockClear();
      revealRequest.mockResolvedValueOnce(true);
      fireEvent.click(pill()!);
      expect(revealRequest).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'other' }),
        document,
        expect.any(AbortSignal),
      );
      cancel('other');
      await waitFor(() =>
        expect(
          document.querySelector('[data-chat-status-pill="approval"]'),
        ).toBeNull(),
      );
      expect(getApprovalClaims().has(threadId)).toBe(false);
    } finally {
      activeChatsStore.removeChat(threadId);
    }
  });

  test('a pending approval is the pill, and no inline approval row repeats it', async () => {
    renderDock(
      buildSession({
        status: 'sending',
        isThinking: true,
        orchestrationStatus: 'awaiting-approval',
        pendingApprovals: ['req-1'],
        messages: [
          { role: 'user', content: 'Edit it', timestamp: 1 },
          { role: 'assistant', content: 'Editing.', timestamp: 2 },
        ],
      } as Partial<ChatSession>),
    );
    await waitFor(() =>
      expect(pill()?.getAttribute('data-chat-status-pill')).toBe('approval'),
    );
    expect(pill()?.textContent).toBe('Needs approval·Review');
    // The mounted pill owns this chat's approval, so the app-wide pill does
    // not float a duplicate over the pane.
    await waitFor(() =>
      expect(getApprovalClaims().has(buildSession().id)).toBe(true),
    );
    // The transcript (a lazy chunk) has rendered the assistant row…
    await screen.findByText('Editing.');
    // …without the inline status the pill replaces.
    expect(screen.queryByText(/Awaiting tool approval/)).toBeNull();
    expect(document.querySelector('.message__thinking')).toBeNull();
  });

  test('a pane covered by the phone Chats list stops claiming its approval, so the app-wide pill shows it', async () => {
    // ChatDock keeps the chat mounted under the phone's Chats list, inside
    // `.chat-dock__reader` with `hidden` and `inert` set.
    const dock = renderDock(
      buildSession({
        status: 'sending',
        orchestrationStatus: 'awaiting-approval',
        pendingApprovals: ['req-covered'],
      } as Partial<ChatSession>),
    );
    const reader = dock.container;
    reader.classList.add('chat-dock__reader');
    await waitFor(() =>
      expect(pill()?.getAttribute('data-chat-status-pill')).toBe('approval'),
    );
    await waitFor(() =>
      expect(getApprovalClaims().has(buildSession().id)).toBe(true),
    );
    act(() => {
      reader.hidden = true;
      reader.inert = true;
    });
    await waitFor(() =>
      expect(getApprovalClaims().has(buildSession().id)).toBe(false),
    );
    // Still presented by the (covered) pane, so its request stays open.
    expect(pill()?.getAttribute('data-chat-status-pill')).toBe('approval');
    act(() => {
      reader.hidden = false;
      reader.inert = false;
    });
    await waitFor(() =>
      expect(getApprovalClaims().has(buildSession().id)).toBe(true),
    );
    dock.unmount();
    expect(getApprovalClaims().has(buildSession().id)).toBe(false);
  });

  test('a stream outage is the pill, not a banner above the composer', async () => {
    // The pill's chunk loads on demand; let it land before faking time.
    await import('../components/status/ChatStatusPillView');
    vi.useFakeTimers();
    const apiBase = 'http://localhost:3242';
    setStreamConnectionState(apiBase, 'caught-up');
    renderDock(buildSession());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => {
      setStreamConnectionState(apiBase, 'interrupted');
    });
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(pill()?.getAttribute('data-chat-status-pill')).toBe('reconnecting');
    expect(document.querySelector('.chat-stream-status')).toBeNull();
    act(() => {
      setStreamConnectionState(apiBase, 'caught-up');
    });
  });

  test('a live turn shows what it is doing in the pill', async () => {
    renderDock(
      buildSession({
        orchestrationSessionStarted: true,
        orchestrationTurnOpen: true,
        status: 'sending',
        messages: [{ role: 'user', content: 'Go', timestamp: 1 }],
      } as Partial<ChatSession>),
    );
    await waitFor(() =>
      expect(pill()?.getAttribute('data-chat-status-pill')).toBe('working'),
    );
    expect(pill()?.textContent).toContain('Working');
  });

  test('Stop says Stopping in the same line until the end of the turn is known', async () => {
    const reply = (over: Partial<ChatSession> = {}) =>
      buildSession({
        orchestrationSessionStarted: true,
        orchestrationTurnOpen: true,
        conversationActivity: {
          conversationId: 'pill-session',
          asOfSequence: 4,
          openTurn: {
            threadId: 'pill-session',
            turnId: 'turn-1',
            startedAt: new Date().toISOString(),
          },
        },
        messages: [{ role: 'user', content: 'Go', timestamp: 1 }],
        ...over,
      });
    const view = renderDock(reply());
    await waitFor(() => expect(pill()?.textContent).toContain('Working'));

    const stop = screen.getByRole('button', { name: 'Stop the current turn' });
    view.update(reply({ stopPending: true, stoppingTurnId: 'turn-1' }));
    expect(stop.hasAttribute('disabled')).toBe(true);
    expect(pill()?.textContent).toContain('Stopping…');
    // Station has answered, the turn's end isn't on the record yet.
    view.update(
      reply({
        orchestrationTurnOpen: false,
        stopSettledTurnId: 'turn-1',
        stoppingTurnId: 'turn-1',
      }),
    );
    expect(pill()?.textContent).toContain('Stopping…');
    expect(stop.isConnected).toBe(true);
    expect(stop.hasAttribute('disabled')).toBe(true);

    view.update(
      reply({
        orchestrationTurnOpen: false,
        conversationActivity: {
          conversationId: 'pill-session',
          asOfSequence: 5,
        },
        stoppingTurnId: 'turn-1',
      }),
    );
    await waitFor(() => expect(pill()).toBeNull());
    expect(stop.isConnected).toBe(false);
  });

  test('a refresh keeps Stopping beside the partial reply still on screen', async () => {
    const session = buildSession({ stoppingTurnId: 'hike' });
    const partial = {
      role: 'assistant' as const,
      turnId: 'hike',
      content: 'The west trail is open.',
    };
    const useTranscript = transcriptHook.useActiveChatTranscript;
    let catchingUp = false;
    const read = vi
      .spyOn(transcriptHook, 'useActiveChatTranscript')
      .mockImplementation((...args) => ({
        ...useTranscript(...args),
        enabled: true,
        settled: true,
        catchingUp,
        messages: catchingUp ? [] : [partial],
      }));
    try {
      const view = renderDock(session);
      await waitFor(() => expect(pill()?.textContent).toContain('Stopping…'));
      catchingUp = true;
      view.update({ ...session });
      expect(pill()?.getAttribute('data-leaving')).toBeNull();
      expect(pill()?.textContent).toContain('Stopping…');
    } finally {
      read.mockRestore();
    }
  });

  test.each(['aborted', 'completed'] as const)(
    'waits for the exact final row (%s) after the activity record closes',
    async (turnEnded) => {
      const partial = {
        role: 'assistant' as const,
        turnId: 'one',
        content: 'Counting stock…',
      };
      const other = {
        role: 'assistant' as const,
        turnId: 'two',
        turnEnded,
        content: 'My earlier reply',
      };
      const session = buildSession({
        stoppingTurnId: 'one',
        orchestrationTurnOpen: false,
        messages: [other, partial],
      });
      const view = renderDock(session);
      await waitFor(() => expect(pill()?.textContent).toContain('Stopping…'));
      view.update({ ...session, messages: [other, { ...partial, turnEnded }] });
      await waitFor(() => expect(pill()).toBeNull());
    },
  );

  test('a request the user already answered is no longer an approval in the pill', async () => {
    renderDock(
      buildSession({
        orchestrationSessionStarted: true,
        orchestrationTurnOpen: true,
        status: 'sending',
        // Still open on the server until `request.resolved`, but answered.
        orchestrationStatus: 'awaiting-approval',
        pendingApprovals: ['req-1'],
        answeredApprovals: ['req-1'],
        messages: [{ role: 'user', content: 'Go', timestamp: 1 }],
      } as Partial<ChatSession>),
    );
    await waitFor(() =>
      expect(pill()?.getAttribute('data-chat-status-pill')).toBe('working'),
    );
    expect(getApprovalClaims().has(buildSession().id)).toBe(false);
  });

  test('an approval the pill cannot bring on screen opens the approval queue', async () => {
    renderDock(
      buildSession({
        status: 'sending',
        orchestrationStatus: 'awaiting-approval',
        pendingApprovals: ['req-offscreen'],
      } as Partial<ChatSession>),
    );
    await waitFor(() =>
      expect(pill()?.getAttribute('data-chat-status-pill')).toBe('approval'),
    );
    const opened = vi.fn();
    window.addEventListener(OPEN_APPROVAL_QUEUE_EVENT, opened);
    (pill() as HTMLButtonElement).click();
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    window.removeEventListener(OPEN_APPROVAL_QUEUE_EVENT, opened);
  });

  test.each(['grouped review', 'phone with loading controls'] as const)(
    'reveals %s in the sheet without opening the queue',
    async (mode) => {
      phoneLayout.current = mode === 'phone with loading controls';
      const groupedRequest = (id: string) => ({
        toolCallId: id,
        toolName: 'Bash',
        type: 'tool-invocation' as const,
        state: 'awaiting-approval' as const,
        needsApproval: true,
        args: { command: `echo ${id}` },
        approvalId: id,
        approvalThreadId: 'pill-session',
        approvalEventId: `event-${id}`,
        allowedDecisions: approvalDecisions(),
      });
      const first = groupedRequest('first');
      const second = groupedRequest('second');
      const approve = vi.fn(async () => 'answered' as const);
      renderDock(
        buildSession({
          status: 'sending',
          orchestrationStatus: 'awaiting-approval',
          pendingApprovals: [second.approvalId],
        }),
        <ApprovalSheetProvider
          requests={[first, second]}
          onApprove={approve}
          reviewInPlace={!phoneLayout.current}
        >
          {phoneLayout.current ? (
            <div data-approval-thread="pill-session" data-approval-id="second">
              <div role="status" aria-label="Loading approval controls" />
            </div>
          ) : (
            <>
              <ToolCallDisplay toolCall={first} onApprove={approve} />
              <ToolCallDisplay toolCall={second} onApprove={approve} />
            </>
          )}
        </ApprovalSheetProvider>,
      );
      if (phoneLayout.current) {
        fireEvent.click(
          await screen.findByRole('button', {
            name: 'Close and answer later',
          }),
        );
      } else {
        await screen.findByRole('button', { name: /Review all/ });
      }
      await waitFor(() =>
        expect(pill()?.getAttribute('data-chat-status-pill')).toBe('approval'),
      );
      const card = document.querySelector<HTMLElement>(
        '[data-approval-id="second"]',
      )!;
      card.getBoundingClientRect = () => new DOMRect(0, 0, 300, 100);
      const scroll = vi.fn();
      card.scrollIntoView = scroll;
      const queueOpened = vi.fn();
      window.addEventListener(OPEN_APPROVAL_QUEUE_EVENT, queueOpened);
      vi.useFakeTimers({
        toFake: ['performance', 'setTimeout', 'clearTimeout'],
      });
      try {
        fireEvent.click(pill()!);
        await act(() => vi.advanceTimersByTimeAsync(500));
        expect(
          screen.getByRole('dialog', {
            name: phoneLayout.current ? 'Needs approval (2)' : 'Approvals (2)',
          }),
        ).toBeTruthy();
        expect(queueOpened).not.toHaveBeenCalled();
        expect(scroll).toHaveBeenCalledOnce();
        expect(approve).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener(OPEN_APPROVAL_QUEUE_EVENT, queueOpened);
      }
    },
  );

  test('coalesces repeated taps and cancels the old reveal when switching chats', async () => {
    const dock = renderDock(
      buildSession({
        status: 'sending',
        orchestrationStatus: 'awaiting-approval',
        pendingApprovals: ['waiting'],
      }),
    );
    await waitFor(() =>
      expect(pill()?.getAttribute('data-chat-status-pill')).toBe('approval'),
    );
    const requested = vi.fn();
    const queueOpened = vi.fn();
    window.addEventListener(REVEAL_APPROVAL_EVENT, requested);
    window.addEventListener(OPEN_APPROVAL_QUEUE_EVENT, queueOpened);
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(pill()!);
      fireEvent.click(pill()!);
      expect(requested).toHaveBeenCalledOnce();
      dock.update(buildSession({ id: 'other-chat' }));
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(queueOpened).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(REVEAL_APPROVAL_EVENT, requested);
      window.removeEventListener(OPEN_APPROVAL_QUEUE_EVENT, queueOpened);
    }
  });

  test('if the pill cannot load, the inline status comes back and nothing is claimed', async () => {
    vi.resetModules();
    vi.doMock('../components/status/ChatStatusPillView', () => {
      throw new Error('chunk failed to load');
    });
    const { ChatDockBody: FreshDockBody } = await import(
      '../components/chat-dock/ChatDockBody'
    );
    const { getApprovalClaims } = await import(
      '../components/status/approvalReveal'
    );
    agentsMock.current = [
      { slug: agentId('codex'), name: 'Codex', available: true },
    ];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FreshDockBody
          activeSession={buildSession({
            status: 'sending',
            isThinking: true,
            orchestrationStatus: 'awaiting-approval',
            pendingApprovals: ['req-1'],
            messages: [
              { role: 'user', content: 'Edit it', timestamp: 1 },
              { role: 'assistant', content: 'Editing.', timestamp: 2 },
            ],
          } as Partial<ChatSession>)}
          chatFontSize={14}
          dockHeight={400}
          showStatsPanel={false}
          modelSupportsAttachments={false}
          fileAttachmentsSupported={false}
          availableModels={[]}
          chatInput={buildChatInput() as any}
          setShowStatsPanel={vi.fn()}
        />
      </QueryClientProvider>,
    );
    // The transcript's own approval status is back…
    await screen.findByText(/Awaiting tool approval/);
    expect(pill()).toBeNull();
    // …and the app-wide queue still owns this chat's approval.
    expect(getApprovalClaims().size).toBe(0);
    vi.doUnmock('../components/status/ChatStatusPillView');
  });
});

test('mixed-request pill routes to permission first even when the question arrived first', async () => {
  revealRequest.mockClear();
  revealRequest.mockResolvedValueOnce(true);
  renderDock(
    buildSession({
      orchestrationStatus: 'awaiting-approval',
      pendingApprovals: ['question', 'permission'],
      pendingRequestKinds: { question: 'input', permission: 'approval' },
    }),
  );
  await waitFor(() => expect(pill()?.textContent).toContain('Needs approval'));
  fireEvent.click(pill()!);
  expect(revealRequest).toHaveBeenCalledWith(
    expect.objectContaining({ requestId: 'permission' }),
    document,
    expect.any(AbortSignal),
  );
});

function WindowQuestionPill({
  approvalHint = false,
}: {
  approvalHint?: boolean;
}) {
  const { pill } = useChatStatusPill({
    activeSession: buildSession(
      approvalHint
        ? { pendingRequestKinds: { 'window-question': 'approval' } }
        : {},
    ),
    streamStatus: undefined,
    turnLive: false,
    enabled: true,
    windowRequests: [
      {
        requestId: 'window-question',
        threadId: 'question-thread',
        requestKind: 'input',
      },
    ],
  });
  return <>{pill}</>;
}

test('a question found only in the event window renders Needs you without snapshot metadata', async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WindowQuestionPill />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(pill()?.textContent).toContain('Needs you'));
});

test('known window input outranks an older conservative approval hint', async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WindowQuestionPill approvalHint />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(pill()?.textContent).toContain('Needs you'));
});

// Last in the file: these settled chats start the transcript reader, whose
// failed reads (no server here) leave module state that later docks see.
describe('ChatDockBody status pill after the turn', () => {
  // The conversation's live tool record, in the partition its events land
  // in: this chat has no Station, so its API base.
  function toolRunningAfterTurn() {
    backgroundTasksStore.ingest(
      {
        provider: 'claude',
        threadId: 'pill-background',
        createdAt: '2026-11-16T10:00:00.000Z',
        method: 'tool.started',
        toolCallId: 'bg-tool',
        toolName: 'Bash',
        arguments: { description: 'Run gate:for' },
      } as never,
      'http://localhost:3242',
    );
  }
  const settledWithAgent = (runningChildWork?: number) =>
    buildSession({
      // Its own chat: the transcript reader keeps state per chat id.
      id: 'pill-background',
      orchestrationSessionStarted: true,
      orchestrationTurnOpen: false,
      status: 'idle',
      messages: [
        { role: 'user', content: 'Go', timestamp: 1 },
        { role: 'assistant', content: 'Started.', timestamp: 2 },
      ],
      backgroundTasks: [
        { taskId: 'agent-1', backgrounded: true, description: 'Inventory' },
      ],
      ...(runningChildWork === undefined
        ? {}
        : {
            conversationActivity: {
              conversationId: 'pill-background',
              asOfSequence: 3,
              runningChildWork: { count: runningChildWork, producers: [] },
            },
          }),
    } as Partial<ChatSession>);

  test('after the turn, the pill counts the agents and tools the strip counts', async () => {
    backgroundTasksStore.reset();
    toolRunningAfterTurn();
    // No Station activity record: the counts come from the chat alone.
    renderDock(settledWithAgent());
    try {
      await waitFor(() =>
        expect(pill()?.textContent).toContain('1 agent and 1 tool running'),
      );
    } finally {
      backgroundTasksStore.reset();
    }
  });

  test("with Station still at zero, the pill names the chat's own running agent", async () => {
    backgroundTasksStore.reset();
    renderDock(settledWithAgent(0));
    try {
      await waitFor(() =>
        expect(pill()?.textContent).toContain('1 agent running'),
      );
      expect(pill()?.textContent).not.toContain('Waiting for background reply');
    } finally {
      backgroundTasksStore.reset();
    }
  });
});
