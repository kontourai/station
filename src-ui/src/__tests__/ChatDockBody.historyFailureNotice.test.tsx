/**
 * @vitest-environment jsdom
 *
 * archive#3427 2. Nothing exercised `ChatDockBody`'s history
 * failure notice before this file. This pins when it shows and what it says:
 * the shared `ErrorState`, only once Station has stopped re-reading the
 * failed read, with the failure owner's copy (or the upgrade copy) and a
 * Retry that re-issues the read. Its inset beside the transcript is measured
 * in `ChatDockFailureStack.geometry.test.tsx`.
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
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ToolCallBatchBoundary } from '../components/chat/ToolCallBatchBoundary';

const batchImport = vi.hoisted(() => ({ loaded: false }));
vi.mock('../components/chat/ToolCallBatch', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../components/chat/ToolCallBatch')>();
  batchImport.loaded = true;
  return actual;
});

const agentsMock = vi.hoisted(() => ({ current: [] as any[] }));
const resyncStream = vi.hoisted(() => vi.fn());

vi.mock(
  '../hooks/orchestration/ensureOrchestrationEventStream',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    resyncOrchestrationEventStream: resyncStream,
  }),
);
const transcriptStateMock = vi.hoisted(() => {
  const create = () => ({
    enabled: false,
    messages: [] as any[],
    events: [] as any[],
    hasMore: false,
    loading: false,
    upgradeRequired: false,
    error: null as Error | null,
    recovering: false,
    loadOlder: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
    setReaderPlace: vi.fn(),
    readerPositionKey: undefined,
  });
  return { create, current: create() };
});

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

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { alias: 'operator' } }),
}));

vi.mock('../contexts/ActiveChatsContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ActiveChatsContext')>()),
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

vi.mock('../hooks/orchestration/useActiveChatTranscript', () => ({
  useActiveChatTranscript: vi.fn(),
}));

vi.mock('../components/chat/FileAttachmentInput', () => ({
  FileAttachmentInput: () => null,
}));

vi.mock('../components/chat/QueuedMessages', () => ({
  QueuedMessages: () => null,
}));

import {
  PUBLIC_HANDSHAKE_SCHEMA_VERSION,
  REMOTE_AUTH_PROTOCOL_VERSION,
  STATION_COMPAT_MIN_CLIENT_PROTOCOL,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts/environment-security';
import {
  resetSessionEventWindowCapabilityCache,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { ChatDockBody } from '../components/chat-dock/ChatDockBody';
import {
  createDefaultChatState,
  hydrateActiveChats,
  serializeActiveChats,
} from '../contexts/active-chats-state';
import { NavigationProvider } from '../contexts/NavigationContext';
import { setStreamConnectionState } from '../hooks/orchestration/streamConnectionState';
import { useActiveChatTranscript } from '../hooks/orchestration/useActiveChatTranscript';
import type { ChatSession } from '../types';

function buildChatInput(handleCancel: () => void) {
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
    handleCancel,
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
    id: 'thread-alpha',
    agentSlug: agentId('codex'),
    agentName: 'Codex',
    title: 'A session whose history failed to load',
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

function buildOrchestrationSession(overrides: Record<string, unknown> = {}) {
  return {
    threadId: 'thread-alpha',
    provider: 'codex',
    status: 'idle',
    lifecycleState: 'idle',
    ...overrides,
  } as any;
}

function renderDock(
  session: ChatSession = buildSession(),
  recordRead: { read?: 'error'; retry?: () => void } = {},
) {
  agentsMock.current = [{ slug: agentId('codex'), name: 'Codex' }];
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const handleCancel = vi.fn();
  const ui = (activeSession: ChatSession) => (
    <QueryClientProvider client={queryClient}>
      <ChatDockBody
        activeSession={activeSession}
        activeOrchestrationSession={buildOrchestrationSession()}
        activeOrchestrationSessionRead={recordRead.read}
        onRetryOrchestrationSessions={recordRead.retry}
        chatFontSize={14}
        dockHeight={400}
        modelSupportsAttachments={false}
        fileAttachmentsSupported={false}
        availableModels={[]}
        chatInput={buildChatInput(handleCancel) as any}
      />
    </QueryClientProvider>
  );
  const view = render(ui(session), { wrapper: NavigationProvider });
  return {
    ...view,
    handleCancel,
    rerenderSession: (next: ChatSession) => view.rerender(ui(next)),
  };
}

describe('ChatDockBody history-failure notice (station#3427)', () => {
  beforeEach(() => {
    agentsMock.current = [];
    vi.mocked(useActiveChatTranscript).mockImplementation(() => ({
      ...transcriptStateMock.current,
      error: transcriptStateMock.current.error ?? undefined,
      watermark: 0,
      partialTurnStartEventIds: new Set<string>(),
      loadTurn: vi.fn(async () => false),
      handoffs: [],
      contextBoundaries: [],
      settled: true,
      revalidating: false,
      catchingUp: false,
      openTurnProjected: false,
    }));
    setStreamConnectionState('http://localhost:3242', 'caught-up');
    transcriptStateMock.current = transcriptStateMock.create();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setClientCredentialResolver(undefined);
    resetSessionEventWindowCapabilityCache();
    setStreamConnectionState('http://localhost:3242', 'caught-up');
  });

  test('warms the collapsed tool renderer for a known conversation before any tool row mounts', async () => {
    renderDock(buildSession({ conversationId: 'conversation-alpha' }));
    // Wait on the dock's import, never by rendering a lazy boundary: a
    // render of the cold boundary would itself warm the chunk under test.
    await waitFor(() => expect(batchImport.loaded).toBe(true));
    const markup = renderToStaticMarkup(
      <ToolCallBatchBoundary
        run={{
          type: 'tool-call-run',
          key: 'cold-run',
          calls: ['a', 'b'].map((toolCallId, index) => ({
            index,
            part: {
              type: 'tool-invocation',
              toolCallId,
              toolName: 'Read',
              args: { file_path: `${toolCallId}.ts` },
              state: 'completed',
            },
          })),
        }}
        renderCall={(part) => <div>{part.toolCallId}</div>}
      />,
    );
    expect(markup).toContain('tool-call-batch__summary');
    expect(markup).not.toContain('data-condensed-run');
  });

  test('an acknowledged Stop with no final row offers another read until it arrives', async () => {
    await import('../components/status/ChatStatusPillView');
    vi.useFakeTimers();
    const history = transcriptStateMock.current;
    history.enabled = true;
    const partial = {
      role: 'assistant',
      turnId: 'trail',
      content: 'The west trail is open.',
    };
    history.messages = [partial];
    const session = buildSession({
      stoppingTurnId: 'trail',
      stopSettledTurnId: 'trail',
    });
    const dock = renderDock(session);
    await act(async () => vi.advanceTimersByTimeAsync(9999));
    const stop = screen.getByRole('button', {
      name: 'Stop requested — waiting for the engine',
    });
    expect(stop.hasAttribute('disabled')).toBe(false);
    expect(stop.getAttribute('aria-disabled')).toBe('true');
    expect(stop.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(stop);
    expect(dock.handleCancel).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(screen.queryByRole('button', { name: /Stop requested/ })).toBeNull();
    const retry = () =>
      screen.getByRole('button', { name: /Reply hasn’t updated.*Load again/ });
    expect(retry().textContent).toContain('Load again');
    await act(async () => {
      fireEvent.click(retry());
    });
    expect(history.reload).toHaveBeenCalledTimes(1);
    // A successful read can still bring back just the partial reply.
    await act(async () => {
      fireEvent.click(retry());
    });
    expect(history.reload).toHaveBeenCalledTimes(2);
    expect(dock.handleCancel).not.toHaveBeenCalled();
    history.messages = [{ ...partial, turnEnded: 'aborted' }];
    dock.rerenderSession({ ...session });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.queryByText('Reply hasn’t updated')).toBeNull();
    expect(
      screen.queryByRole('button', {
        name: /Stop requested|Stop the current turn/,
      }),
    ).toBeNull();
  });

  test.each([true, false])(
    'a reload while stopping restores Stop only for a server-open turn (open=%s)',
    async (open) => {
      const saved = serializeActiveChats({
        'thread-alpha': {
          ...createDefaultChatState({
            agentSlug: agentId('codex'),
            agentName: 'Codex',
            title: 'Trail',
            conversationId: 'trail',
          }),
          stopPending: open,
          stoppingTurnId: 'one',
          stopSettledTurnId: open ? undefined : 'one',
        },
      });
      const restored = hydrateActiveChats(saved)['thread-alpha']!;
      expect(restored).toBeDefined();
      const { stopPending, stoppingTurnId, stopSettledTurnId } = restored;
      expect([stopPending, stoppingTurnId, stopSettledTurnId]).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
      const activity = {
        conversationId: 'trail',
        asOfSequence: 4,
        openTurn: open
          ? {
              turnId: 'one',
              threadId: 'thread-alpha',
              startedAt: new Date().toISOString(),
            }
          : undefined,
      };
      renderDock(
        buildSession({
          stopPending,
          stoppingTurnId,
          stopSettledTurnId,
          conversationActivity: activity,
        }),
      );
      if (open) {
        const stop = await screen.findByRole('button', {
          name: 'Stop the current turn',
        });
        expect(stop.hasAttribute('disabled')).toBe(false);
        expect(stop.getAttribute('aria-disabled')).not.toBe('true');
        expect(stop.getAttribute('aria-busy')).not.toBe('true');
      } else {
        expect(
          screen.queryByRole('button', {
            name: /Stop requested|Stop the current turn/,
          }),
        ).toBeNull();
      }
    },
  );

  test('Resync refreshes both the failed transcript and the failed execution record', async () => {
    const retryRecord = vi.fn();
    transcriptStateMock.current.enabled = true;
    transcriptStateMock.current.error = new Error(
      'Observation was disconnected',
    );
    transcriptStateMock.current.messages = [
      { role: 'user', content: 'Retained message', timestamp: 1 },
    ];
    renderDock(buildSession({ orchestrationSessionStarted: true }), {
      read: 'error',
      retry: retryRecord,
    });
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Status unavailable — resync this conversation',
      }),
    );
    await waitFor(() => {
      expect(transcriptStateMock.current.reload).toHaveBeenCalledOnce();
      expect(retryRecord).toHaveBeenCalledOnce();
    });
  });

  test('a stalled real SDK history reload aborts, releases Resync and permits a slow successful retry', async () => {
    const realTranscript = await vi.importActual<
      typeof import('../hooks/orchestration/useActiveChatTranscript')
    >('../hooks/orchestration/useActiveChatTranscript');
    vi.mocked(useActiveChatTranscript).mockImplementation(
      realTranscript.useActiveChatTranscript,
    );
    setClientCredentialResolver(() => ({
      origin: 'http://localhost:3242',
      credential: 'fixture',
    }));
    let reads = 0;
    let stalledSignal: AbortSignal | null | undefined;
    let release!: () => void;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(
          input instanceof Request ? input.url : String(input),
        ).pathname;
        if (path === '/.well-known/station/v1')
          return Response.json({
            schemaVersion: PUBLIC_HANDSHAKE_SCHEMA_VERSION,
            environmentId: 'recovery-test',
            authentication: {
              scheme: 'bearer',
              protocolVersion: REMOTE_AUTH_PROTOCOL_VERSION,
            },
            transports: {
              http: REMOTE_AUTH_PROTOCOL_VERSION,
              sse: REMOTE_AUTH_PROTOCOL_VERSION,
              websocket: REMOTE_AUTH_PROTOCOL_VERSION,
            },
            compatibility: {
              serverVersion: '0.4.1',
              protocolVersion: STATION_COMPAT_PROTOCOL_VERSION,
              minClientProtocol: STATION_COMPAT_MIN_CLIENT_PROTOCOL,
            },
            capabilities: { sessionEventWindow: true },
          });
        if (
          path === '/api/orchestration/conversations/thread-alpha/event-window'
        ) {
          reads++;
          if (reads === 1)
            return Response.json(
              { success: false, error: 'Initial history unavailable' },
              { status: 401 },
            );
          if (reads === 2) {
            stalledSignal = init?.signal;
            // Even a transport that ignores cancellation must not hold the UI guard.
            return new Promise<Response>(() => {});
          }
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          return Response.json({
            success: true,
            data: {
              protocolVersion: 1,
              conversationId: 'thread-alpha',
              events: [],
              watermark: 0,
              hasMore: false,
            },
          });
        }
        throw new Error(`Unexpected recovery request: ${path}`);
      },
    );
    vi.stubGlobal('fetch', fetchMock);
    renderDock(
      buildSession({
        conversationId: 'thread-alpha',
        orchestrationSessionStarted: true,
      }),
    );
    await screen.findByRole('textbox');
    const resync = await screen.findByRole('button', {
      name: 'Status unavailable — resync this conversation',
    });
    expect(reads).toBe(1);
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(resync);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(reads).toBe(2);
    expect(
      screen.getByRole('button', { name: /Resyncing conversation/ }),
    ).toHaveProperty('disabled', true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(stalledSignal?.aborted).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe(
      "Couldn't load messagesRetry",
    );
    const retry = screen.getByRole('button', {
      name: 'Status unavailable — resync this conversation',
    });
    expect(retry).toHaveProperty('disabled', false);
    await act(async () => {
      fireEvent.click(retry);
      await vi.advanceTimersByTimeAsync(40_000);
    });
    expect(reads).toBe(3);
    expect(
      screen.getByRole('button', { name: /Resyncing conversation/ }),
    ).toHaveProperty('disabled', true);
    await act(async () => {
      release();
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(
      screen.queryByRole('button', { name: /resync this conversation/ }),
    ).toBeNull();
    // The read that succeeded cleared the failure it replaced.
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // The real reader behind the real dock: one read that could not reach
  // Station is read again before anything is reported, and the read that
  // lands leaves no failure behind.
  test('a history read that could not reach Station is re-read before the dock reports it', async () => {
    const realTranscript = await vi.importActual<
      typeof import('../hooks/orchestration/useActiveChatTranscript')
    >('../hooks/orchestration/useActiveChatTranscript');
    vi.mocked(useActiveChatTranscript).mockImplementation(
      realTranscript.useActiveChatTranscript,
    );
    setClientCredentialResolver(() => ({
      origin: 'http://localhost:3242',
      credential: 'fixture',
    }));
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(
          input instanceof Request ? input.url : String(input),
        ).pathname;
        if (path === '/.well-known/station/v1')
          return Response.json({
            schemaVersion: PUBLIC_HANDSHAKE_SCHEMA_VERSION,
            environmentId: 'recovery-test',
            authentication: {
              scheme: 'bearer',
              protocolVersion: REMOTE_AUTH_PROTOCOL_VERSION,
            },
            transports: {
              http: REMOTE_AUTH_PROTOCOL_VERSION,
              sse: REMOTE_AUTH_PROTOCOL_VERSION,
              websocket: REMOTE_AUTH_PROTOCOL_VERSION,
            },
            compatibility: {
              serverVersion: '0.4.1',
              protocolVersion: STATION_COMPAT_PROTOCOL_VERSION,
              minClientProtocol: STATION_COMPAT_MIN_CLIENT_PROTOCOL,
            },
            capabilities: { sessionEventWindow: true },
          });
        if (
          path === '/api/orchestration/conversations/thread-alpha/event-window'
        ) {
          reads++;
          if (reads === 1) throw new TypeError('Failed to fetch');
          return Response.json({
            success: true,
            data: {
              protocolVersion: 1,
              conversationId: 'thread-alpha',
              events: [
                {
                  sequence: 1,
                  event: {
                    eventId: 'recovered-turn',
                    method: 'turn.started',
                    provider: 'codex',
                    threadId: 'thread-alpha',
                    turnId: 'turn-1',
                    prompt: 'Recovered question',
                    createdAt: '2026-11-01T00:00:01.000Z',
                  },
                },
              ],
              watermark: 1,
              hasMore: false,
            },
          });
        }
        throw new Error(`Unexpected recovery request: ${path}`);
      }),
    );
    renderDock(
      buildSession({
        conversationId: 'thread-alpha',
        orchestrationSessionStarted: true,
      }),
    );
    await waitFor(() => expect(reads).toBe(1));
    // Let the failed read settle into the dock before looking.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(reads).toBe(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /resync this conversation/ }),
    ).toBeNull();

    expect(
      await screen.findByText('Recovered question', undefined, {
        timeout: 5_000,
      }),
    ).toBeTruthy();
    expect(reads).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test.each(['caught-up', 'closed'] as const)(
    'a retained approval cannot hide recovery while the stream is %s',
    async (stream) => {
      transcriptStateMock.current.enabled = true;
      transcriptStateMock.current.error = new Error('History unavailable');
      setStreamConnectionState('http://localhost:3242', stream);
      renderDock(
        buildSession({
          pendingApprovals: ['stale-approval'],
          orchestrationStatus: 'awaiting-approval',
        }),
      );
      expect(
        await screen.findByRole('button', {
          name:
            stream === 'closed'
              ? 'Check connection — repair the connection'
              : 'Status unavailable — resync this conversation',
        }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /Needs approval/ }),
      ).toBeNull();
    },
  );

  test('says nothing when history is enabled and healthy', () => {
    transcriptStateMock.current.enabled = true;
    renderDock();

    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('says nothing when history is simply disabled for this session', () => {
    transcriptStateMock.current.enabled = false;
    transcriptStateMock.current.error = new Error('would be moot');
    renderDock();

    expect(screen.queryByRole('alert')).toBeNull();
  });

  test("a failed refresh over held rows is one shared notice with the failure owner's copy and a Retry", () => {
    transcriptStateMock.current.enabled = true;
    transcriptStateMock.current.error = new Error('ECONNREFUSED host:8443');
    transcriptStateMock.current.messages = [
      { role: 'user', content: 'hi', timestamp: 1 },
    ] as any;
    renderDock();

    const notice = screen.getByRole('alert');
    // The shared state owner, not a hand-rolled alert.
    expect(notice.classList.contains('error-state')).toBe(true);
    expect(notice.querySelector('.empty--compact')).not.toBeNull();
    expect(notice.textContent).toBe(
      "Couldn't refresh messagesCould not reach Station. Check the connection, then try again.Retry",
    );
    expect(document.body.textContent).not.toContain('ECONNREFUSED');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(transcriptStateMock.current.reload).toHaveBeenCalledOnce();
  });

  test("a failed read with nothing held takes the empty transcript's place", () => {
    transcriptStateMock.current.enabled = true;
    transcriptStateMock.current.error = new Error('ECONNREFUSED host:8443');
    renderDock();

    const notice = screen.getByRole('alert');
    expect(notice.querySelector('.empty--prominent')).not.toBeNull();
    expect(notice.textContent).toBe(
      "Couldn't load messagesCould not reach Station. Check the connection, then try again.Retry",
    );
    expect(screen.queryByText('Start a chat')).toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  test('an unexplained failure says only what failed: Retry already says to try again', () => {
    transcriptStateMock.current.enabled = true;
    transcriptStateMock.current.error = new Error('Internal fixture detail');
    renderDock();

    expect(screen.getByRole('alert').textContent).toBe(
      "Couldn't load messagesRetry",
    );
  });

  test('Retry is pending while the read it started is in flight', () => {
    transcriptStateMock.current.enabled = true;
    transcriptStateMock.current.error = new Error('ECONNREFUSED host:8443');
    transcriptStateMock.current.loading = true;
    renderDock();

    expect(screen.getByRole('button', { name: 'Retry' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  test('renders the upgrade copy, not the raw error, when an upgrade is required', () => {
    transcriptStateMock.current.enabled = true;
    transcriptStateMock.current.upgradeRequired = true;
    transcriptStateMock.current.error = new Error('should not print');
    transcriptStateMock.current.messages = [
      { role: 'user', content: 'hi', timestamp: 1 },
    ] as any;
    renderDock();

    const notice = screen.getByRole('alert');
    expect(notice.textContent).toContain('Update Station to read this chat.');
    expect(notice.textContent).not.toContain('should not print');
  });

  /*
   * The screenshot this fixes: a red "Session history is unavailable" banner
   * over the transcript while the strip above the composer said "Catching
   * up". A failed read Station is still re-reading is not a failure to report
   * yet, in the transcript or in the status pill.
   */
  test('a failed read Station is still re-reading is reported nowhere until it gives up', async () => {
    transcriptStateMock.current.enabled = true;
    transcriptStateMock.current.error = new Error('ECONNREFUSED host:8443');
    transcriptStateMock.current.recovering = true;
    transcriptStateMock.current.messages = [
      { role: 'user', content: 'Held question', timestamp: 1 },
    ] as any;
    const session = buildSession({ orchestrationSessionStarted: true });
    const view = renderDock(session);
    // The held rows stay on screen under no notice.
    expect(await screen.findByText('Held question')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    // Recovery gave up: the notice and the pill's Resync appear together.
    transcriptStateMock.current.recovering = false;
    view.rerenderSession({ ...session });
    expect(screen.getByRole('alert').textContent).toContain(
      "Couldn't refresh messages",
    );
    const resync = await screen.findByRole('button', {
      name: 'Status unavailable — resync this conversation',
    });

    // The stream dropped again: both go quiet while it reconnects.
    transcriptStateMock.current.recovering = true;
    view.rerenderSession({ ...session });
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(resync.isConnected).toBe(false));
    expect(screen.getByText('Held question')).toBeTruthy();
  });

  test('with nothing held, a read still being re-read shows the loading stage, not an empty chat or a failure', () => {
    transcriptStateMock.current.enabled = true;
    transcriptStateMock.current.error = new Error('ECONNREFUSED host:8443');
    transcriptStateMock.current.recovering = true;
    const session = buildSession({ orchestrationSessionStarted: true });
    const view = renderDock(session);

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Start a chat')).toBeNull();
    expect(
      document.querySelector('.conversation-loading')?.textContent,
    ).toContain('Loading messages');

    transcriptStateMock.current.recovering = false;
    view.rerenderSession({ ...session });
    expect(document.querySelector('.conversation-loading')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(
      "Couldn't load messages",
    );
  });

  test.each([
    'orphaned',
    'elsewhere',
    'reconnecting',
    'later-status',
    'dialog',
    'approval-focus',
  ])(
    'Resync coalesces retries and completes recovery with %s focus/status',
    async (scenario) => {
      resyncStream.mockClear();
      let release!: () => void;
      transcriptStateMock.current.enabled = true;
      transcriptStateMock.current.error = new Error(
        'Native request queue is full',
      );
      transcriptStateMock.current.messages = [
        { role: 'user', content: 'hi', timestamp: 1 },
      ];
      transcriptStateMock.current.reload.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      const view = renderDock();
      const composer = await screen.findByRole('textbox');
      const pill = await screen.findByRole('button', {
        name: 'Status unavailable — resync this conversation',
      });
      try {
        act(() => pill.focus());
        expect(document.activeElement).toBe(pill);
        // Same-tick activations exercise the owner guard before disabled paints.
        act(() => {
          for (let i = 0; i < 5; i++) fireEvent.click(pill);
        });
        const pending = await screen.findByRole('button', {
          name: 'Resyncing conversation — resync this conversation',
        });
        expect(pending).toHaveProperty('disabled', true);
        expect(pending.getAttribute('aria-busy')).toBe('true');
        expect(
          screen
            .getAllByRole('status')
            .some((status) => status.textContent === 'Resyncing conversation'),
        ).toBe(true);
        expect(transcriptStateMock.current.reload).toHaveBeenCalledTimes(1);
        expect(resyncStream).toHaveBeenCalledTimes(1);
        // Model the browser's blur-to-body when a focused control is disabled;
        // jsdom keeps disabled buttons focused and their blur() is a no-op.
        document.body.tabIndex = -1;
        act(() => document.body.focus());
        document.body.removeAttribute('tabindex');
        expect(document.activeElement).toBe(document.body);
        let elsewhere: HTMLElement | undefined;
        if (scenario === 'elsewhere') {
          render(<input aria-label="Another input" />);
          elsewhere = screen.getByRole('textbox', { name: 'Another input' });
          act(() => elsewhere?.focus());
        }
        if (scenario === 'dialog')
          render(<div role="dialog" aria-label="Open dialog" />);
        if (scenario === 'reconnecting' || scenario === 'approval-focus') {
          act(() =>
            setStreamConnectionState(
              'http://localhost:3242',
              'interrupted',
              Date.now() - 3_000,
            ),
          );
          const reconnecting = await screen.findByRole('button', {
            name: 'Reconnecting',
          });
          if (scenario === 'approval-focus') {
            act(() => reconnecting.focus());
            elsewhere = reconnecting;
            view.rerenderSession(
              buildSession({
                pendingApprovals: ['retained-approval'],
                orchestrationStatus: 'awaiting-approval',
              }),
            );
          }
        }
        await act(async () => {
          transcriptStateMock.current.error = null;
          release();
        });
        if (scenario === 'reconnecting' || scenario === 'approval-focus') {
          act(() =>
            setStreamConnectionState('http://localhost:3242', 'receiving'),
          );
          await screen.findByRole('button', {
            name: 'Catching up',
          });
          act(() =>
            setStreamConnectionState('http://localhost:3242', 'caught-up'),
          );
          if (scenario === 'approval-focus')
            await screen.findByRole('button', { name: /Needs approval/ });
          else await screen.findByText('Connected');
        }
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
        expect(document.activeElement).toBe(
          scenario === 'elsewhere' || scenario === 'approval-focus'
            ? elsewhere
            : scenario === 'dialog'
              ? document.body
              : composer,
        );
        expect(
          screen
            .getAllByRole('status')
            .some((status) =>
              status.textContent?.startsWith('Conversation resynced.'),
            ),
        ).toBe(true);
        expect(
          screen.queryByRole('button', { name: /resync this conversation/ }),
        ).toBeNull();
        if (scenario === 'later-status') {
          view.rerenderSession(
            buildSession({
              orchestrationSessionStarted: true,
              orchestrationTurnOpen: true,
              status: 'sending',
            }),
          );
          await screen.findAllByText('Working', { exact: true });
          expect(
            screen
              .getAllByRole('status')
              .some((status) => status.textContent?.includes('resynced')),
          ).toBe(false);
        }
      } finally {
        release?.();
      }
    },
  );

  test('background work the record last reported is shown as last known, not as current, while history is unavailable', async () => {
    transcriptStateMock.current.enabled = true;
    transcriptStateMock.current.error = new Error(
      'Native request queue is full',
    );
    transcriptStateMock.current.messages = [
      { role: 'user', content: 'hi', timestamp: 1 },
    ] as any;
    renderDock(
      buildSession({
        conversationActivity: {
          conversationId: 'thread-alpha',
          asOfSequence: 3,
          runningChildWork: { count: 1, producers: ['engine-subagent'] },
        },
      } as Partial<ChatSession>),
    );

    expect(
      await screen.findByText(
        'Last known: background task running (status unavailable)',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Background task running')).toBeNull();
  });

  test('a resync that ends in blocked repair does not complete on a later reconnect', async () => {
    transcriptStateMock.current.enabled = true;
    transcriptStateMock.current.error = new Error('History unavailable');
    transcriptStateMock.current.messages = [
      { role: 'user', content: 'hi', timestamp: 1 },
    ] as any;
    let release!: () => void;
    transcriptStateMock.current.reload.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    renderDock(buildSession());
    await screen.findByRole('textbox');
    fireEvent.click(
      await screen.findByRole('button', {
        name: /Status unavailable — resync/,
      }),
    );
    await screen.findByRole('button', { name: /Resyncing conversation/ });
    document.body.tabIndex = -1;
    act(() => document.body.focus());
    document.body.removeAttribute('tabindex');

    act(() =>
      setStreamConnectionState(
        'http://localhost:3242',
        'interrupted',
        Date.now() - 3000,
      ),
    );
    await screen.findByRole('button', { name: 'Reconnecting' });
    act(() => setStreamConnectionState('http://localhost:3242', 'closed'));
    await screen.findByRole('button', { name: /Check connection/ });
    await act(async () => {
      transcriptStateMock.current.error = null;
      release();
    });
    // A later, unrelated reconnect is not completion of the failed recovery.
    act(() => setStreamConnectionState('http://localhost:3242', 'caught-up'));
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /Check connection/ }),
      ).toBeNull(),
    );
    expect(screen.queryByText(/Conversation resynced/)).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  test('a cached paint still being re-read offers no approval answer until the read lands', async () => {
    let revalidating = true;
    vi.mocked(useActiveChatTranscript).mockImplementation(() => ({
      ...transcriptStateMock.current,
      error: undefined,
      watermark: 1,
      partialTurnStartEventIds: new Set<string>(),
      loadTurn: vi.fn(async () => false),
      handoffs: [],
      contextBoundaries: [],
      settled: true,
      revalidating,
      catchingUp: false,
      openTurnProjected: false,
    }));
    transcriptStateMock.current.enabled = true;
    transcriptStateMock.current.messages = [
      { role: 'user', content: 'Delegate the tests', timestamp: 1 },
    ];
    // A request no row can answer: only the pending-approvals strip offers it.
    transcriptStateMock.current.events = [
      {
        sequence: 1,
        event: {
          eventId: 'cached-request',
          provider: 'claude',
          threadId: 'thread-alpha',
          method: 'request.opened',
          requestId: 'req-cached',
          allowedDecisions: approvalDecisions(),
          requestType: 'approval',
          title: 'Allow Bash',
          payload: { toolName: 'Bash', toolCallId: 'sub-call', agentId: 'a1' },
          createdAt: '2026-11-01T00:00:01.000Z',
        },
      },
    ];
    const session = buildSession({
      conversationId: 'conversation-alpha',
      orchestrationSessionStarted: true,
    });
    const view = renderDock(session);
    await screen.findByText('Delegate the tests');
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();

    revalidating = false;
    view.rerenderSession({ ...session });
    expect(
      await screen.findByRole('button', { name: 'Allow once' }),
    ).toBeTruthy();
  });
});
