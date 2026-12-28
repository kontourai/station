/**
 * @vitest-environment jsdom
 *
 * archive#3299 (defect 1): one stream failure rendered TWICE — once as the
 * turn-adjacent card in the transcript and again as the session failure
 * banner under the composer. Sharing the translation (`translateChatError`)
 * is right; what was missing is arbitration over which surface OWNS the
 * presentation for a given failure.
 *
 * The decided ownership: the transcript surface (the `[CHAT_ERROR]` marker
 * card / the ephemeral failure notice / the projected error row) owns a
 * failure it already carries, because it sits with the turn it belongs to.
 * The banner is the COLD-ARRIVAL surface (archive#3213: a deep link at an
 * already-failed session whose transcript carries nothing) and must keep
 * rendering there — these tests pin both directions.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import {
  applyEngineStartWaitFrame,
  clearEngineStartWaits,
} from '../hooks/orchestration/engineStartWaits';

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'test', name: 'Test Station' },
    captureCredentialEvidence: () => undefined,
  }),
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  // archive#3764: the dock's empty-transcript filler renders `ChatEmptyState`,
  // which gates its guided variant on the catalog's loaded state.
  useAgentsLoaded: () => true,
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:3242' }),
  useHostRequestAuthorityScope: () => undefined,
}));

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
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

vi.mock('../hooks/useToolApproval', () => ({
  useToolApproval: () => vi.fn(),
}));

vi.mock('../hooks/useActiveChatSessions', () => ({
  useSendMessage: () => vi.fn(),
}));

vi.mock('../components/chat/StreamingMessage', () => ({
  StreamingMessage: (props: { hideProgressSilence?: boolean }) => (
    <div
      data-testid="streaming-message"
      data-hide-progress-silence={String(Boolean(props.hideProgressSilence))}
    >
      Streaming
    </div>
  ),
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
  ChatInputArea: () => <div data-testid="chat-input-area" />,
}));

vi.mock('../components/chat/QueuedMessages', () => ({
  QueuedMessages: (props: {
    metadata?: Array<{ id: string }>;
    onSendMessageNow?: (messageId: string) => Promise<void>;
    onRetry?: () => void;
  }) => {
    const messageId = props.metadata?.[0]?.id;
    return (
      <div data-testid="queued-messages">
        {props.onSendMessageNow && messageId ? (
          <button
            type="button"
            onClick={() => props.onSendMessageNow?.(messageId)}
          >
            Send now
          </button>
        ) : null}
        {props.onRetry ? (
          <button type="button" onClick={props.onRetry}>
            Retry
          </button>
        ) : null}
      </div>
    );
  },
}));

const drainQueuedMessageOnTurnCompleted = vi.hoisted(() => vi.fn());
const sendPendingMessageNow = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);
vi.mock('../hooks/orchestration/queueDrain', () => ({
  drainQueuedMessageOnTurnCompleted,
}));
vi.mock('../hooks/orchestration/sendPendingMessageNow', () => ({
  sendPendingMessageNow,
}));

import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { ChatDockBody } from '../components/chat-dock/ChatDockBody';
import type { ChatSession } from '../types';

const RAW_STREAM_ERROR =
  "Failed to execute 'close' on 'ReadableStreamDefaultController': Unexpected end of JSON input";
const LAZY_TRANSCRIPT_TIMEOUT_MS = 5_000;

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

function buildSession(overrides: Partial<ChatSession>): ChatSession {
  return {
    id: 'failure-ownership-session',
    agentSlug: agentId('dev-agent'),
    agentName: 'Dev Agent',
    title: 'Failure ownership chat',
    source: 'manual',
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: 'error',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [],
    ...overrides,
  };
}

function failedOrchestrationSession(): OrchestrationSessionSummary {
  // archive#1778/archive#3241: no cast. The previous cast was hiding `status:
  // 'errored'`, which the wire shape does not admit (the union spells it
  // `error`), so this fixture described a session that cannot occur.
  return {
    threadId: 'failure-ownership-session',
    provider: 'claude',
    lifecycleState: 'failed',
    status: 'error',
    controlMode: 'station-owned',
    blockedReason: RAW_STREAM_ERROR,
    answerability: { answerable: true },
    isLoaded: true,
    isPersisted: true,
    eventCount: 4,
    createdAt: '2026-08-19T00:00:00.000Z',
    updatedAt: '2026-08-19T00:05:00.000Z',
  };
}

function renderDock(
  session: ChatSession,
  activeOrchestrationSession: OrchestrationSessionSummary | null,
  chatInput: ReturnType<typeof buildChatInput> = buildChatInput(),
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ChatDockBody
        activeSession={session}
        activeOrchestrationSession={activeOrchestrationSession}
        chatFontSize={14}
        dockHeight={400}
        showStatsPanel={false}
        modelSupportsAttachments={false}
        fileAttachmentsSupported={false}
        availableModels={[]}
        chatInput={chatInput as any}
        setShowStatsPanel={vi.fn()}
        onNewChat={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

describe('ChatDockBody session-failure ownership (station#3299)', () => {
  test('a failed continuation check does not repeat a historical failure beside the composer', async () => {
    renderDock(
      buildSession({
        conversationId: 'old-conversation',
        conversationOpenFailed: true,
      }),
      failedOrchestrationSession(),
    );

    expect(await screen.findByText(/Couldn't check this chat/)).toBeTruthy();
    expect(screen.queryByTestId('chat-dock-session-failure')).toBeNull();
  });

  test('REPRO: a failure the transcript already carries renders exactly once — the banner defers to the turn-adjacent card', async () => {
    // The live shape: `handleRuntimeErrorEvent` appended the failure marker
    // into this chat's messages when the runtime.error arrived, and the
    // server's session record folded to failed with the same cause mirrored
    // in blockedReason. One failure, one rendering.
    const session = buildSession({
      messages: [
        { role: 'user', content: 'summarize this repo', timestamp: 1 },
        {
          role: 'user',
          content: `[SYSTEM_EVENT] [CHAT_ERROR] ${RAW_STREAM_ERROR}`,
          timestamp: 2,
        },
      ] as ChatSession['messages'],
    });

    renderDock(session, failedOrchestrationSession());

    // The transcript card renders the failure (translated). ChatMessageList
    // mounts through a LazyBoundary, so wait for the card to appear.
    await waitFor(
      () => expect(document.querySelector('.system-event')).toBeTruthy(),
      { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
    );
    // The session banner defers: one failure must not have two surfaces and
    // two dismiss/retry targets in the same frame.
    expect(screen.queryByTestId('chat-dock-session-failure')).toBeNull();
  });

  // The live Grok Build shape: the first send carried images the engine
  // does not take, the server folded the session to a first-send failure
  // whose record carries only the ATTRIBUTION sentence, and the send path
  // wrote its own translated notice. Text arbitration could not match the two,
  // so the dock showed both — the card's advice and the banner's "send a
  // message to try to continue this chat" for a session that never began.
  const refusedFirstSend = (): OrchestrationSessionSummary => ({
    ...failedOrchestrationSession(),
    lifecycleState: 'idle',
    status: 'ready',
    blockedReason: 'Station refused the send before it started.',
    terminalAttribution: {
      kind: 'send_refused',
      detail: 'Station refused the send before it started.',
    },
    eventCount: 1,
  });

  test('a refused first send renders once: the send notice owns it, not a second banner', () => {
    const session = buildSession({
      status: 'error',
      messages: [
        {
          id: 'ephemeral-refusal',
          role: 'system',
          content:
            "**This engine can't take these attachments**\n\nThis engine did not advertise image attachment support. Nothing was sent.",
          timestamp: 1,
          ephemeral: true,
        },
      ] as ChatSession['messages'],
    });

    renderDock(session, refusedFirstSend());

    expect(screen.queryByTestId('chat-dock-session-failure')).toBeNull();
  });

  test('a cold arrival at a refused first send says nothing ran, not "continue this session"', async () => {
    renderDock(buildSession({ messages: [] }), refusedFirstSend());

    const banner = await screen.findByTestId('chat-dock-session-failure');
    expect(banner.textContent).toContain(
      'Station refused the send before it started.',
    );
    expect(banner.textContent).toContain('Nothing reached the agent.');
    expect(banner.textContent).not.toContain('continue this session');
  });

  test('cold arrival at a failed session still renders the banner (station#3213 preserved)', async () => {
    // Deep link / tab switch: the transcript carries nothing about the
    // failure — the banner is the only surface that can say it.
    const session = buildSession({
      messages: [
        { role: 'user', content: 'summarize this repo', timestamp: 1 },
      ] as ChatSession['messages'],
    });

    renderDock(session, failedOrchestrationSession());

    expect(await screen.findByTestId('chat-dock-session-failure')).toBeTruthy();
  });

  // the exact live shape. `handleRuntimeErrorEvent`
  // writes the cause into the streaming shell AND flips `status` to `error` in
  // the same update, which suppresses that shell — so the text was present in
  // state, ownership stood down for it, and the reader saw a red Failed chip
  // over a transcript that just stopped. Ownership must follow a VISIBLE
  // element, not a string.
  test('REPRO: a failure that only exists in the suppressed streaming shell still gets a visible reason', async () => {
    const session = buildSession({
      status: 'error',
      messages: [
        { role: 'user', content: 'summarize this repo', timestamp: 1 },
      ] as ChatSession['messages'],
      streamingMessage: {
        role: 'assistant',
        content: '',
        contentParts: [{ type: 'text', content: RAW_STREAM_ERROR }],
      },
    } as Partial<ChatSession>);

    renderDock(session, failedOrchestrationSession());

    expect(await screen.findByTestId('chat-dock-session-failure')).toBeTruthy();
  });

  test.each([
    ['no turnId', undefined],
    ['a turnId', 'turn-1'],
  ])(
    'a mid-turn runtime.error with %s produces exactly one visible reason element',
    async (_name, turnId) => {
      const session = buildSession({
        status: 'error',
        messages: [
          { role: 'user', content: 'summarize this repo', timestamp: 1 },
          {
            role: 'user',
            content: `[SYSTEM_EVENT] [CHAT_ERROR] ${RAW_STREAM_ERROR}`,
            timestamp: 2,
            ...(turnId ? { turnId } : {}),
          },
        ] as ChatSession['messages'],
        streamingMessage: {
          role: 'assistant',
          content: '',
          contentParts: [{ type: 'text', content: RAW_STREAM_ERROR }],
        },
      } as Partial<ChatSession>);

      renderDock(session, failedOrchestrationSession());

      await waitFor(
        () => expect(document.querySelector('.system-event')).toBeTruthy(),
        { timeout: LAZY_TRANSCRIPT_TIMEOUT_MS },
      );
      expect(document.querySelectorAll('.system-event')).toHaveLength(1);
      expect(screen.queryByTestId('chat-dock-session-failure')).toBeNull();
    },
  );

  /**
   * archive#3769: the DURABLE arrival, beside the live one above. A thread
   * cold-opened from its event window replays `turn.started` →
   * `runtime.error` → `turn.aborted` through
   * `packages/shared/src/runtime-event-projection.ts`, which writes the cause
   * as an ordinary assistant text part carrying `runtimeError: true`. That row
   * renders, so the banner must defer to it exactly as it does to the live
   * `[CHAT_ERROR]` marker — otherwise the reader gets the raw cause under the
   * turn AND a translated banner under that, one incident in two vocabularies.
   *
   * The existing "cold arrival" case above defines itself as a transcript that
   * carries NOTHING about the failure, so this shape — transcript carries it,
   * from events rather than from a marker — was untested.
   */
  test('REPRO: a failure replayed from the durable event window renders once — the banner defers to the projected row', () => {
    const session = buildSession({
      messages: [
        { role: 'user', content: 'summarize this repo', timestamp: 1 },
        {
          role: 'assistant',
          content: '',
          contentParts: [
            {
              type: 'text',
              content: `⚠️ ${RAW_STREAM_ERROR}`,
              runtimeError: true,
            },
          ],
          timestamp: 2,
        },
      ] as ChatSession['messages'],
    });

    renderDock(session, failedOrchestrationSession());

    expect(screen.queryByTestId('chat-dock-session-failure')).toBeNull();
  });

  /**
   * The discriminating half: the SAME visible text with no projection marker
   * on it is not a failure surface. Ownership follows the projection's own
   * flag, so a message that merely quotes the cause cannot silence the banner.
   */
  test('an unmarked row quoting the same cause does not silence the banner', () => {
    const session = buildSession({
      messages: [
        { role: 'user', content: 'summarize this repo', timestamp: 1 },
        {
          role: 'assistant',
          content: '',
          contentParts: [{ type: 'text', content: `⚠️ ${RAW_STREAM_ERROR}` }],
          timestamp: 2,
        },
      ] as ChatSession['messages'],
    });

    renderDock(session, failedOrchestrationSession());

    expect(screen.getByTestId('chat-dock-session-failure')).toBeTruthy();
  });

  test('a healthy session renders no banner at all', () => {
    const session = buildSession({ status: 'idle' });
    renderDock(session, null);
    expect(screen.queryByTestId('chat-dock-session-failure')).toBeNull();
  });
});

// #765 A2/A3: the stall watchdog's `progressSilence` projection, surfaced in
// the chat it is about. Before this the server logged
// `Turn stall detected (observe-only)` and only Home/Sessions rows showed
// it; the affected chat said "Working…" indefinitely with no Stop pointer.
describe('ChatDockBody turn-stall notice (#765)', () => {
  function stalledOrchestrationSession(): OrchestrationSessionSummary {
    return {
      threadId: 'failure-ownership-session',
      provider: 'claude',
      lifecycleState: 'running',
      status: 'running',
      controlMode: 'station-owned',
      hasActiveTurn: true,
      turnProgress: {
        lastProgressEventAt: '2026-08-29T12:00:00.000Z',
        progressSilence: {
          detectedAt: '2026-08-29T12:03:00.000Z',
          windowMs: 180_000,
          silentSinceEventAt: '2026-08-29T12:00:00.000Z',
          provider: 'claude',
        },
      },
      answerability: { answerable: true },
      isLoaded: true,
      isPersisted: true,
      eventCount: 4,
      createdAt: '2026-08-29T11:00:00.000Z',
      updatedAt: '2026-08-29T12:03:00.000Z',
    };
  }

  test('reports observed silence without inferring a retry and offers Stop while the turn is in flight', () => {
    const chatInput = buildChatInput();
    // `isTurnInFlight` — status 'sending' is the local in-flight signal.
    const session = buildSession({ status: 'sending' });
    // Four minutes after the last progress event, so the elapsed reading is
    // a known value rather than however long ago the fixture's date is.
    const now = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse('2026-08-29T12:04:00.000Z'));
    renderDock(session, stalledOrchestrationSession(), chatInput);

    expect(screen.getByTestId('chat-dock-turn-stall-notice')).toBeTruthy();
    // The ladder's word, naming who went quiet, in the one duration format;
    // main's "No response from X … Still waiting." was a second way of
    // saying it.
    expect(
      screen.getByText('Claude Code has been quiet for 4m 0s'),
    ).toBeTruthy();
    now.mockRestore();
    expect(screen.queryByText(/retrying/i)).toBeNull();
    expect(screen.queryByText(/No response/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /stop this turn/i }));
    expect(chatInput.handleCancel).toHaveBeenCalledTimes(1);
  });

  test('renders no stall notice once the turn has settled, even with a stale projection', () => {
    const session = buildSession({ status: 'idle' });
    renderDock(session, stalledOrchestrationSession());
    expect(screen.queryByTestId('chat-dock-turn-stall-notice')).toBeNull();
  });

  // #2309 (ported from the independent verifier): the conversation record
  // carries the silence for a turn running in a lineage child; the root
  // session's summary has none.
  test('shows the record silence for a lineage-child turn when the root summary has none, and only there', async () => {
    const summary = stalledOrchestrationSession();
    delete (summary as { turnProgress?: unknown }).turnProgress;
    const session = buildSession({
      status: 'idle',
      messages: [
        { role: 'user', content: 'run the long job', timestamp: Date.now() },
      ],
      conversationId: 'conv-2309-stall',
      conversationActivity: {
        conversationId: 'conv-2309-stall',
        asOfSequence: 5,
        openTurn: {
          turnId: 't1',
          threadId: 'conv-2309-stall:child',
          startedAt: '2026-08-29T11:59:00.000Z',
        },
        progressSilence: {
          detectedAt: '2026-08-29T12:03:00.000Z',
          windowMs: 180_000,
          silentSinceEventAt: '2026-08-29T12:00:00.000Z',
          provider: 'claude',
        },
      },
    });
    renderDock(session, summary);
    expect(screen.getByTestId('chat-dock-turn-stall-notice')).toBeTruthy();
    // The notice, with its Stop action, is the one presentation of this
    // observation: the streaming row is told not to repeat it.
    await waitFor(() =>
      expect(
        screen
          .getByTestId('streaming-message')
          .getAttribute('data-hide-progress-silence'),
      ).toBe('true'),
    );
  });

  test('with a record that holds no silence, a stale root-summary silence is not shown', () => {
    const session = buildSession({
      status: 'idle',
      conversationId: 'conv-2309-stall',
      conversationActivity: {
        conversationId: 'conv-2309-stall',
        asOfSequence: 6,
        openTurn: {
          turnId: 't1',
          threadId: 'conv-2309-stall:child',
          startedAt: '2026-08-29T11:59:00.000Z',
        },
      },
    });
    renderDock(session, stalledOrchestrationSession());
    expect(screen.queryByTestId('chat-dock-turn-stall-notice')).toBeNull();
  });

  test('renders no stall notice for a healthy in-flight turn', () => {
    const summary = stalledOrchestrationSession();
    delete (summary as { turnProgress?: unknown }).turnProgress;
    const session = buildSession({ status: 'sending' });
    renderDock(session, summary);
    expect(screen.queryByTestId('chat-dock-turn-stall-notice')).toBeNull();
  });
});

// #4568: a person's engine start queued behind another engine start. The
// server publishes the wait on the Session's summary only while it lasts.
describe('ChatDockBody engine-start capacity wait (#4568)', () => {
  function waitingSummary(
    engineStartWait?: OrchestrationSessionSummary['engineStartWait'],
  ): OrchestrationSessionSummary {
    return {
      threadId: 'failure-ownership-session',
      provider: 'claude',
      lifecycleState: 'idle',
      status: 'ready',
      controlMode: 'station-owned',
      ...(engineStartWait ? { engineStartWait } : {}),
      answerability: { answerable: true },
      isLoaded: true,
      isPersisted: true,
      eventCount: 4,
      createdAt: '2026-11-06T11:00:00.000Z',
      updatedAt: '2026-11-06T12:00:00.000Z',
    };
  }

  test('shows the wait while the send is in flight and clears it when Station does', () => {
    const view = renderDock(
      buildSession({ status: 'sending' }),
      waitingSummary({ since: '2026-11-06T12:00:00.000Z' }),
    );
    expect(
      screen.getByTestId('chat-dock-engine-start-wait').textContent,
    ).toContain('Waiting for another engine to start');

    view.unmount();
    renderDock(buildSession({ status: 'sending' }), waitingSummary());
    expect(screen.queryByTestId('chat-dock-engine-start-wait')).toBeNull();
  });

  test("a brand-new chat's first start, with no Session summary yet, shows the wait the stream reported", () => {
    applyEngineStartWaitFrame('http://localhost:3242', {
      threadId: 'failure-ownership-session',
      wait: { since: '2026-11-06T12:00:00.000Z' },
    });
    try {
      const view = renderDock(buildSession({ status: 'sending' }), null);
      expect(
        screen.getByTestId('chat-dock-engine-start-wait').textContent,
      ).toContain('Waiting for another engine to start');
      view.unmount();
      // Once the send settled, the reported wait claims nothing.
      renderDock(buildSession({ status: 'idle' }), null);
      expect(screen.queryByTestId('chat-dock-engine-start-wait')).toBeNull();
    } finally {
      clearEngineStartWaits('http://localhost:3242');
    }
  });

  test('a stale wait on the summary is not shown once the send has settled', () => {
    renderDock(
      buildSession({ status: 'idle' }),
      waitingSummary({ since: '2026-11-06T12:00:00.000Z' }),
    );
    expect(screen.queryByTestId('chat-dock-engine-start-wait')).toBeNull();
  });
});

describe('#2309 the dock queue: "Send now" and Retry are explicit sends', () => {
  const conversationId = 'conv-2309-queue';
  const openTurn = {
    turnId: 't-queue',
    threadId: `${conversationId}:child`,
    startedAt: '2026-08-29T11:59:00.000Z',
  };

  test('with no turn open and messages still queued, "Send now" sends the head as an explicit request', async () => {
    drainQueuedMessageOnTurnCompleted.mockClear();
    renderDock(
      buildSession({
        status: 'idle',
        conversationId,
        queuedMessages: ['still waiting'],
        queuedMessageMetadata: [{ id: 'pending-id', mode: 'queue' }],
        conversationActivity: { conversationId, asOfSequence: 9 },
      }),
      null,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Send now' }));
    expect(sendPendingMessageNow).toHaveBeenCalledWith(
      expect.any(String),
      'failure-ownership-session',
      'pending-id',
      undefined,
    );
  });

  test('a healthy open turn keeps explicit Send now available; Retry remains an explicit request', async () => {
    drainQueuedMessageOnTurnCompleted.mockClear();
    renderDock(
      buildSession({
        status: 'idle',
        conversationId,
        queuedMessages: ['behind the turn'],
        queuedMessageMetadata: [{ id: 'pending-active-id', mode: 'queue' }],
        queuedMessageFailure: { message: 'engine paused', at: 1 },
        conversationActivity: { conversationId, asOfSequence: 10, openTurn },
      }),
      null,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(screen.queryByRole('button', { name: 'Send now' })).not.toBeNull();
    expect(drainQueuedMessageOnTurnCompleted).toHaveBeenCalledWith(
      expect.any(String),
      'failure-ownership-session',
      true,
      true,
      undefined,
    );
  });
});
