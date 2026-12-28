import { STATION_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
/** @vitest-environment jsdom */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { STEERING_ENGINE_DURABILITY } from '@kontourai/station-contracts/engine-capability-matrix';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, useEffect, useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { outboundDispatch } from '../lib/outboundQueue';

const fetchCapability = vi.hoisted(() => vi.fn());
const fetchWindow = vi.hoisted(() => vi.fn());
const fetchConversationWindow = vi.hoisted(() => vi.fn());
const transcriptMounts = vi.hoisted(() => vi.fn());
const queueMounts = vi.hoisted(() => vi.fn());
const composerProps = vi.hoisted(() => vi.fn());
const updateChatSpy = vi.hoisted(() => vi.fn());
const outboxProps = vi.hoisted(() => vi.fn());

vi.mock('@kontourai/station-sdk', async () => ({
  useAgentsQuery: (options: { enabled?: boolean }) => {
    expect(options.enabled).toBe(false);
    return { data: undefined };
  },
  useConfigQuery: (options: { enabled?: boolean }) => {
    expect(options.enabled).toBe(false);
    return { data: undefined };
  },
  useFeaturePreviewsQuery: () => ({ data: [] }),
  // No held message waits for an engine's setup in these chats.
  usePluginVisibilityQuery: () => ({ data: undefined, error: null }),
  isPluginVisibilityForbidden: () => false,
  // No engine has a sign-in to report in these chats.
  useEngineConnectionsQuery: () => ({ data: [] }),
  // #3418: the live body names Sessions in Station tool rows.
  useOrchestrationSessionsQuery: () => ({ data: [] }),
  // The rewind row's live-continuity read: nothing declared in these chats.
  useSessionLiveContinuityQuery: () => ({
    data: { live: false, rewind: 'none', fork: 'none' },
    refetch: () => {},
  }),
  useRewindSessionToTurnMutation: () => ({
    mutateAsync: async () => ({ kind: 'refused', reason: 'unsupported' }),
    isPending: false,
  }),
  useProjectChatDefaultsQuery: () => ({
    data: undefined,
    isFetching: false,
    isPending: false,
  }),
  fetchSessionEventWindowCapability: (...args: unknown[]) =>
    fetchCapability(...args),
  fetchOrchestrationSessionEventWindow: (...args: unknown[]) =>
    fetchWindow(...args),
  fetchOrchestrationConversationEventWindow: (...args: unknown[]) =>
    fetchConversationWindow(...args),
  claimSessionEventWindowCapabilityRecovery: () => false,
  resetSessionEventWindowCapabilityRecovery: vi.fn(),
  SESSION_EVENT_WINDOW_CAPABILITY_RETRY_MS: 30_000,
  SESSION_EVENT_WINDOW_UNSUPPORTED_RETRY_MS: 60_000,
  // archive#3764: the empty-transcript filler renders `ChatEmptyState`, which
  // reads system status to decide between the guided rescue and the normal copy.
  useSystemStatusForApiBaseQuery: () => ({ data: undefined }),
  // station#2236: the checkpoints fetch rides the SDK authenticated
  // transport. These cases never provoke it; wired to an empty envelope
  // through the real reader so an accidental call resolves as data, never
  // as an unlisted-export throw — and with no fetch involved, so the
  // offline cases stay hermetic.
  getJson: async () =>
    new Response(JSON.stringify({ success: true, data: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  readEnvelopeOrThrow: (await import('../../../packages/sdk/src/client/http'))
    .readEnvelopeOrThrow,
}));
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: null,
    captureCredentialEvidence: () => undefined,
  }),
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  // archive#3764: the empty-transcript filler renders `ChatEmptyState`.
  useAgentsLoaded: () => true,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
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
vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({
    updateChat: updateChatSpy,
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
vi.mock('../hooks/useShareReceiver', () => ({ useShareReceiver: () => {} }));
vi.mock('../hooks/useSTT', () => ({
  useSTT: () => ({ state: 'idle', transcript: '' }),
}));
vi.mock('../hooks/useTTS', () => ({ useTTS: () => ({ speak: vi.fn() }) }));
vi.mock('../components/chat/ChatInputArea', () => ({
  ChatInputArea: (props: unknown) => {
    composerProps(props);
    return null;
  },
}));
const queuedMessagesProps = vi.hoisted(() => vi.fn());
vi.mock('../components/chat/QueuedMessages', () => ({
  // The outbox's rows render inside this one list.
  QueuedMessages: (props: { outbox?: { node: ReactNode } }) => {
    queuedMessagesProps(props);
    return props.outbox?.node ?? null;
  },
}));
vi.mock('../components/chat/ChatMessageList', () => ({
  ChatMessageList: ({ activeSession }: any) => {
    useEffect(() => {
      transcriptMounts();
    }, []);
    return (
      <div data-testid="transcript">
        {activeSession.messages
          .map((message: any) => message.content)
          .join('\n')}
      </div>
    );
  },
}));
vi.mock('../components/chat/OutboundQueuedMessages', () => ({
  OutboundQueuedMessages: (props: unknown) => {
    outboxProps(props);
    useEffect(() => {
      queueMounts();
    }, []);
    return <div data-testid="offline-queue">Offline queue</div>;
  },
}));

import { ChatDockBody } from '../components/chat-dock/ChatDockBody';
import type { ChatSession } from '../types';

const chatInput = {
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

function session(revision: number): ChatSession {
  return {
    id: 'offline-thread',
    agentSlug: agentId('dev-agent'),
    agentName: 'Dev Agent',
    title: 'Offline chat',
    source: 'manual',
    input: '',
    attachments: [],
    queuedMessages: [],
    inputHistory: [],
    status: 'idle',
    createdAt: 1,
    updatedAt: revision,
    messages: [],
    orchestrationSessionStarted: true,
    orchestrationDurability: STATION_ENGINE_DURABILITY,
    orchestrationHistoryRevision: revision,
    outboundQueuedTurns: [
      {
        clientTurnId: 'queued-1',
        content: 'queued while offline',
        createdAt: 1,
        status: 'pending',
      },
    ],
  } as ChatSession;
}

function DockFixture({
  current,
  read = 'present',
}: {
  current: ChatSession;
  read?: 'present' | 'pending';
}) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  useEffect(() => () => client.clear(), [client]);
  return (
    <QueryClientProvider client={client}>
      <ChatDockBody
        activeSession={current}
        activeOrchestrationSessionRead={read}
        chatFontSize={14}
        dockHeight={400}
        showStatsPanel={false}
        modelSupportsAttachments={false}
        fileAttachmentsSupported={false}
        availableModels={[]}
        chatInput={chatInput as any}
        setShowStatsPanel={vi.fn()}
      />
    </QueryClientProvider>
  );
}

function dock(current: ChatSession) {
  return <DockFixture current={current} />;
}

describe('the outbox facts the pending list reads', () => {
  test('only a row the person must settle needs review; an open window’s copy is its own follow-up', async () => {
    const withTurns = (
      turns: NonNullable<ChatSession['outboundQueuedTurns']>,
    ): ChatSession => ({ ...session(0), outboundQueuedTurns: turns });
    const lastOutbox = () =>
      queuedMessagesProps.mock.lastCall?.[0]?.outbox as {
        count: number;
        needsReview: boolean;
        notSent: boolean;
      };
    const { rerender } = render(
      dock(
        withTurns([
          {
            clientTurnId: 'held-open',
            content: 'queued in another window',
            createdAt: 1,
            status: 'pending',
            heldElsewhere: true,
          },
          {
            clientTurnId: 'next',
            content: 'sends on its own',
            createdAt: 2,
            status: 'pending',
          },
        ]),
      ),
    );
    await waitFor(() =>
      expect(lastOutbox()).toMatchObject({
        count: 2,
        needsReview: false,
        notSent: 0,
      }),
    );
    rerender(
      dock(
        withTurns([
          {
            clientTurnId: 'held-closed',
            content: 'queued in a window that closed',
            createdAt: 1,
            status: 'pending',
            heldElsewhere: true,
            heldByClosedWindow: true,
          },
        ]),
      ),
    );
    await waitFor(() =>
      expect(lastOutbox()).toMatchObject({
        needsReview: true,
        notSent: 0,
      }),
    );
    rerender(
      dock(
        withTurns([
          {
            clientTurnId: 'failed',
            content: 'not sent',
            createdAt: 1,
            status: 'failed',
          },
        ]),
      ),
    );
    await waitFor(() =>
      expect(lastOutbox()).toMatchObject({ needsReview: true, notSent: 1 }),
    );
  });

  test('Send on a closed-window copy releases its outbox key for server inbox handoff', async () => {
    const send = vi.spyOn(outboundDispatch, 'sendHeld').mockResolvedValue();
    const closed = {
      clientTurnId: 'held-closed',
      content: 'saved input',
      createdAt: 1,
      status: 'pending' as const,
      heldElsewhere: true as const,
      heldByClosedWindow: true as const,
    };
    const running: ChatSession = {
      ...session(0),
      status: 'sending',
      orchestrationTurnOpen: true,
      queuedMessages: [],
      outboundQueuedTurns: [closed],
    };
    try {
      outboxProps.mockClear();
      updateChatSpy.mockClear();
      render(dock(running));
      await waitFor(() => expect(outboxProps).toHaveBeenCalled());
      const { onSendHeld } = outboxProps.mock.lastCall![0] as {
        onSendHeld: (turn: typeof closed) => Promise<void>;
      };
      await onSendHeld(closed);
      expect(send).toHaveBeenCalledExactlyOnceWith(
        'held-closed',
        undefined,
        undefined,
      );
      expect(updateChatSpy).not.toHaveBeenCalledWith(
        'offline-thread',
        expect.objectContaining({ queuedMessages: expect.anything() }),
      );
    } finally {
      send.mockRestore();
    }
  });
});

describe('ChatDockBody offline settling (station#2605)', () => {
  test('dismissing the refused turn returns the composer to normal', async () => {
    // Recovery is the same derivation running over the remaining turns:
    // once the durable refused row is gone, workspaceRefused re-derives
    // false and ordinary Send returns (the transition
    // itself was previously untested).
    const refused = session(0);
    refused.outboundQueuedTurns = [
      {
        clientTurnId: 'queued-1',
        content: 'queued while offline',
        createdAt: 1,
        status: 'failed',
        lastError: 'Workspace refusal: original workspace unavailable',
      },
    ];

    const { rerender } = render(dock(refused));
    await waitFor(() =>
      expect(composerProps).toHaveBeenLastCalledWith(
        expect.objectContaining({ workspaceRefused: true }),
      ),
    );

    const cleared = session(0);
    cleared.outboundQueuedTurns = [];
    rerender(dock(cleared));
    await waitFor(() =>
      expect(composerProps).toHaveBeenLastCalledWith(
        expect.objectContaining({ workspaceRefused: false }),
      ),
    );
  });

  test('keeps loaded transcript and queue components mounted through repeated rejected history reloads', async () => {
    fetchConversationWindow.mockReset();
    fetchCapability.mockResolvedValue(true);
    fetchConversationWindow
      .mockResolvedValueOnce({
        protocolVersion: 1,
        conversationId: 'offline-thread',
        // This fixture is deliberately the one-session legacy/root shape: a
        // later handoff would point this field at the newest child session.
        currentSessionId: 'offline-thread',
        watermark: 1,
        hasMore: false,
        events: [
          {
            sequence: 1,
            event: {
              eventId: 'turn-1',
              method: 'turn.started',
              provider: 'codex',
              threadId: 'offline-thread',
              createdAt: '2026-08-13T00:00:00.000Z',
              prompt: 'Saved transcript',
            },
          },
        ],
      })
      .mockRejectedValue(new Error('Station unreachable'));
    const view = render(dock(session(0)));
    await screen.findByTestId('transcript');
    await screen.findByTestId('offline-queue');
    expect(screen.getByTestId('transcript').textContent).toContain(
      'Saved transcript',
    );
    const firstTranscriptMounts = transcriptMounts.mock.calls.length;
    const firstQueueMounts = queueMounts.mock.calls.length;

    for (const revision of [1, 2, 3]) {
      view.rerender(dock(session(revision)));
      await waitFor(() =>
        expect(fetchConversationWindow).toHaveBeenCalledTimes(revision + 1),
      );
      expect(screen.getByTestId('transcript').textContent).toContain(
        'Saved transcript',
      );
      expect(document.querySelector('.conversation-loading')).toBeNull();
      expect(screen.queryByLabelText('Loading chat')).toBeNull();
      expect(screen.queryByText('Loading offline messages')).toBeNull();
      // A failed refresh says what did not happen and offers Retry over the
      // transcript it kept, without the raw cause.
      expect(screen.getByRole('alert').textContent).toBe(
        "Couldn't refresh messagesRetry",
      );
      expect(screen.queryByText(/Station unreachable/)).toBeNull();
    }

    fetchConversationWindow.mockResolvedValue({
      protocolVersion: 1,
      conversationId: 'offline-thread',
      currentSessionId: 'offline-thread',
      watermark: 2,
      hasMore: false,
      events: [],
    });
    view.rerender(dock(session(4)));
    await waitFor(() =>
      expect(fetchConversationWindow).toHaveBeenCalledTimes(5),
    );
    await waitFor(() =>
      expect(screen.queryByText(/Saved transcript/)).toBeNull(),
    );

    expect(transcriptMounts).toHaveBeenCalledTimes(firstTranscriptMounts);
    expect(queueMounts).toHaveBeenCalledTimes(firstQueueMounts);
  });
  test('a turn ending refreshes the transcript in place, without a loading state', async () => {
    fetchConversationWindow.mockReset();
    fetchCapability.mockResolvedValue(true);
    fetchConversationWindow
      .mockResolvedValueOnce({
        protocolVersion: 1,
        conversationId: 'offline-thread',
        currentSessionId: 'offline-thread',
        watermark: 1,
        hasMore: false,
        events: [
          {
            sequence: 1,
            event: {
              eventId: 'turn-1',
              method: 'turn.started',
              provider: 'codex',
              threadId: 'offline-thread',
              createdAt: '2026-08-13T00:00:00.000Z',
              prompt: 'Saved transcript',
            },
          },
        ],
      })
      // The refetch a finished turn triggers (history revision bump) is
      // still in flight while the assertions run.
      .mockReturnValue(new Promise(() => {}));
    const view = render(dock(session(0)));
    await screen.findByTestId('transcript');
    const firstTranscriptMounts = transcriptMounts.mock.calls.length;

    view.rerender(dock(session(1)));
    await waitFor(() =>
      expect(fetchConversationWindow).toHaveBeenCalledTimes(2),
    );
    expect(screen.getByTestId('transcript').textContent).toContain(
      'Saved transcript',
    );
    // A refresh of a transcript already on screen is not "loading": no
    // skeleton and no "Start new chat" escape under the finished answer.
    expect(document.querySelector('.conversation-loading')).toBeNull();
    expect(screen.queryByLabelText('Loading chat')).toBeNull();
    expect(screen.queryByText('Catching up')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start new chat' })).toBeNull();
    expect(transcriptMounts).toHaveBeenCalledTimes(firstTranscriptMounts);
  });

  test('switching chats never shows the previous chat’s retained transcript', async () => {
    fetchConversationWindow.mockReset();
    fetchCapability.mockResolvedValue(true);
    fetchConversationWindow
      .mockResolvedValueOnce({
        protocolVersion: 1,
        conversationId: 'offline-thread',
        currentSessionId: 'offline-thread',
        watermark: 1,
        hasMore: false,
        events: [
          {
            sequence: 1,
            event: {
              eventId: 'turn-1',
              method: 'turn.started',
              provider: 'codex',
              threadId: 'offline-thread',
              createdAt: '2026-08-13T00:00:00.000Z',
              prompt: 'Saved transcript',
            },
          },
        ],
      })
      // Chat B's first read is still in flight.
      .mockReturnValue(new Promise(() => {}));
    const view = render(dock(session(0)));
    await screen.findByTestId('transcript');

    view.rerender(
      dock({ ...session(0), id: 'another-thread', title: 'Another chat' }),
    );
    await waitFor(() =>
      expect(fetchConversationWindow).toHaveBeenCalledTimes(2),
    );
    // B has never loaded: it is loading, and A's transcript is not B's.
    expect(await screen.findAllByLabelText('Loading chat')).not.toHaveLength(0);
    expect(document.querySelector('.conversation-loading')).not.toBeNull();
    expect(screen.queryByText(/Saved transcript/)).toBeNull();
  });

  test('steering support stays loading until the Session projection arrives', async () => {
    const active: ChatSession = {
      ...session(0),
      status: 'sending',
      orchestrationDurability: undefined,
    };
    const view = render(<DockFixture current={active} read="pending" />);
    await waitFor(() =>
      expect(composerProps).toHaveBeenLastCalledWith(
        expect.objectContaining({
          busyFollowUp: 'queue',
          busySteeringUnavailableReason: 'Loading steering support…',
        }),
      ),
    );
    expect(queuedMessagesProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        canSteer: false,
        steeringUnavailableReason: 'Loading steering support…',
      }),
    );
    view.rerender(
      <DockFixture
        current={{
          ...active,
          orchestrationDurability: STEERING_ENGINE_DURABILITY,
        }}
        read="present"
      />,
    );
    await waitFor(() =>
      expect(composerProps).toHaveBeenLastCalledWith(
        expect.objectContaining({
          busyFollowUp: 'steer',
          busySteeringUnavailableReason: undefined,
        }),
      ),
    );
  });

  test('canSteer requires live execution and native steering fidelity', async () => {
    // Server enforcement (typed refusal) is the backstop, but the issue
    // requires the AFFORDANCE to be absent without an active turn: pin the
    // ChatDockBody derivation, not just the row component's prop handling.
    const idle = session(0);
    idle.orchestrationProvider = 'claude';
    idle.orchestrationDurability = STEERING_ENGINE_DURABILITY;
    idle.queuedMessages = ['queued steer'];
    const view = render(dock(idle));
    // Wait for the ASSERTION, not merely for the first call: the derivation
    // settles across a re-render, so waiting on "has been called" and then
    // asserting on the LAST call reads whichever render happened to land
    // first. Under corpus load that is the pre-settle render, which made this
    // file fail in four consecutive full-regression runs while passing in
    // isolation. Matches the pattern the rest of this file already uses.
    await waitFor(() =>
      expect(queuedMessagesProps).toHaveBeenLastCalledWith(
        expect.objectContaining({ canSteer: false }),
      ),
    );

    queuedMessagesProps.mockClear();
    const active = session(0);
    active.orchestrationProvider = 'claude';
    active.orchestrationDurability = STEERING_ENGINE_DURABILITY;
    active.queuedMessages = ['queued steer'];
    active.status = 'sending';
    view.rerender(dock(active));
    await waitFor(() =>
      expect(queuedMessagesProps).toHaveBeenLastCalledWith(
        expect.objectContaining({ canSteer: true }),
      ),
    );

    queuedMessagesProps.mockClear();
    view.rerender(dock({ ...active, orchestrationDurability: undefined }));
    await waitFor(() =>
      expect(queuedMessagesProps).toHaveBeenLastCalledWith(
        expect.objectContaining({
          canSteer: false,
          steeringUnavailableReason:
            'Station couldn’t confirm steering support. Queue your message for the next turn.',
        }),
      ),
    );

    expect(composerProps).toHaveBeenLastCalledWith(
      expect.objectContaining({
        busyFollowUp: 'queue',
        busySteeringUnavailableReason:
          'Station couldn’t confirm steering support. Queue your message for the next turn.',
        busySteeringDiagnostic:
          'Steering unavailable: the host did not report a durability profile.',
      }),
    );

    for (const state of ['emulated', 'none'] as const) {
      queuedMessagesProps.mockClear();
      view.rerender(
        dock({
          ...active,
          orchestrationDurability: {
            ...STEERING_ENGINE_DURABILITY,
            steerPlacement: {
              state,
              detail: 'The server reports no native steering channel.',
            },
          },
        }),
      );
      await waitFor(() =>
        expect(queuedMessagesProps).toHaveBeenLastCalledWith(
          expect.objectContaining({
            canSteer: false,
            steeringUnavailableReason: undefined,
          }),
        ),
      );
      expect(composerProps).toHaveBeenLastCalledWith(
        expect.objectContaining({ busySteeringDiagnostic: undefined }),
      );
    }
  });
});
