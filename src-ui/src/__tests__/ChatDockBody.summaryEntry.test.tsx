/** @vitest-environment jsdom */

/**
 * The dock never draws the transcript's own "Summarize chat" button, as on
 * main: its menus carry Summarize (#3310). A chat the dock opens while its
 * open read resolves, a replay and a read-only chat all show no summary
 * affordance in the transcript when no summary exists.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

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
  sendPendingMessageNow,
}));

const summaries = vi.hoisted(() => ({ reads: 0 }));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useSessionSummaryQuery: () => {
    summaries.reads += 1;
    return { data: null, isLoading: false, isSuccess: true, error: null };
  },
}));

import { ChatDockBody } from '../components/chat-dock/ChatDockBody';
import type { ChatSession } from '../types';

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

function renderDock(
  session: ChatSession,
  activeOrchestrationSession: null,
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
        modelSupportsAttachments={false}
        fileAttachmentsSupported={false}
        availableModels={[]}
        chatInput={chatInput as any}
        onNewChat={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

const readOnly: ChatSession['conversationOpenState'] = {
  status: 'resolved',
  conversation: {
    id: 'summary-conversation',
    source: 'runtime',
    agentSlug: agentId('dev-agent'),
    title: 'Summary chat',
    createdAt: '2026-12-20T12:00:00Z',
    updatedAt: '2026-12-20T12:00:00Z',
    messageCount: 2,
    mutable: false,
    answerability: { answerable: true },
  },
  currentSessionId: 'failure-ownership-session',
  transcript: { available: true, owner: 'runtime', messageCount: 2 },
  canContinue: false,
  answerability: { answerable: true },
  recoveryActions: [],
} as unknown as ChatSession['conversationOpenState'];

test.each<[string, Partial<ChatSession>]>([
  [
    'while its open read resolves (every reload)',
    { conversationOpenPending: true },
  ],
  [
    'in a replay',
    {
      replay: { sourceThreadId: 'thread-1', tapeEventCount: 1 },
    } as Partial<ChatSession>,
  ],
  ['in a read-only chat', { conversationOpenState: readOnly }],
  ['in a writable chat', {}],
])(
  'the dock transcript draws no Summarize button %s',
  async (_label, overrides) => {
    summaries.reads = 0;
    renderDock(
      buildSession({
        status: 'idle',
        conversationId: 'summary-conversation',
        messages: [
          { role: 'user', content: 'Plan the release' },
          { role: 'assistant', content: 'Here is the plan.' },
        ] as ChatSession['messages'],
        ...overrides,
      }),
      null,
    );
    // The card has read its (empty) summary, so it had its chance to draw.
    await waitFor(() => expect(summaries.reads).toBeGreaterThan(0));
    await screen.findByText('Here is the plan.');
    expect(screen.queryByRole('button', { name: /Summarize chat/ })).toBeNull();
    expect(
      screen.queryByRole('complementary', { name: 'Derived chat summary' }),
    ).toBeNull();
  },
);
