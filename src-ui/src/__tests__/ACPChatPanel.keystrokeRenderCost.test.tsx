// @vitest-environment jsdom
//
// A coding-tab composer key writes `input` to the active-chats store and
// re-renders the panel through `useChatInput`. The transcript under the
// shared ConversationBody is memoized; this file holds the panel and the body
// to the props and context that keep that memo effective while the person
// types: the panel's session must not carry the draft, the connection context
// value must keep its identity, and the body's settled footer and history
// notices must not be fresh elements on every render.

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { memo } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useAgentsQuery: () => ({ data: [] }),
  useEngineConnectionsQuery: () => ({ data: [] }),
  useProjectQuery: () => ({ data: undefined, isLoading: false }),
  useConfigQuery: () => ({ data: undefined, dataUpdatedAt: 0 }),
}));
vi.mock('../build-info', () => ({ verifiedBuildLabel: null }));
// Providers answer with stable identities across renders, as the real ones do.
const stableProviders = vi.hoisted(() => ({
  connections: {
    activeConnection: { id: 'saved-kontour', name: 'Kontour' },
    captureCredentialEvidence: () => undefined,
  },
  agents: [{ slug: 'codex', name: 'Codex' }],
  navigation: { navigate: () => {} },
}));
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => stableProviders.connections,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => stableProviders.agents,
  useAgentsLoaded: () => true,
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { alias: 'operator', name: 'Operator Person' } }),
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn(), dismissToast: vi.fn() }),
}));
vi.mock('../hooks/useACPConnections', () => ({
  useACPConnections: () => ({ data: [] }),
}));
vi.mock('../hooks/useActiveChatSessions', () => ({
  useCreateChatSession: () => () => SESSION_ID,
  useSendMessage: () => vi.fn(),
  useCancelMessage: () => vi.fn(),
}));
// The real hook's shape for what this test observes: it follows the store's
// draft and hands the panel a new object on every key, as typing does.
vi.mock('../hooks/useChatInput', async () => {
  const { useActiveChatSelector } = await import(
    '../contexts/ActiveChatsContext'
  );
  return {
    useChatInput: ({ sessionId }: { sessionId: string }) => {
      const input = useActiveChatSelector(
        sessionId,
        (state) => state?.input ?? '',
      );
      return {
        quotes: [],
        input,
        attachments: [],
        attachmentStages: [],
        slashCommands: [],
      };
    },
  };
});
vi.mock('../components/chat/ChatInputArea', () => ({
  ChatInputArea: ({ input }: { input?: string }) => (
    <div data-testid="acp-composer">{input}</div>
  ),
}));
vi.mock('../components/chat/SessionSummaryCard', () => ({
  SessionSummaryCard: () => null,
}));
vi.mock('../hooks/useShareReceiver', () => ({ useShareReceiver: () => {} }));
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
vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => stableProviders.navigation,
  useNavigation: () => stableProviders.navigation,
  useNavigationOptional: () => stableProviders.navigation,
}));
vi.mock('../contexts/MessageContextContext', () => ({
  useMessageContextContext: () => ({ getComposedContext: () => '' }),
}));

// The transcript's render probe, behind the same memo boundary and context
// read as the real list.
const transcriptRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('../components/chat/ChatMessageList', async () => {
  const { useConversationConnection } = await import(
    '../components/conversation/ConversationConnectionContext'
  );
  return {
    ChatMessageList: memo(function TranscriptProbe(props: {
      emptyState?: React.ReactNode;
      historyNotice?: React.ReactNode;
      transcriptFooter?: React.ReactNode;
    }) {
      useConversationConnection();
      transcriptRenders.count += 1;
      return (
        <div data-testid="acp-messages">
          {props.historyNotice}
          {props.emptyState}
          {props.transcriptFooter}
        </div>
      );
    }),
  };
});

// One conversation read per case, each answer stable across renders, as the
// controller's own memoized window is.
const STABLE_MESSAGES = [
  { role: 'assistant' as const, content: 'Build is green.', timestamp: 1 },
];
const reloadHistory = vi.fn();
const transcriptCase = vi.hoisted(() => ({
  current: 'plain' as 'plain' | 'failed' | 'elided',
}));
const ELIDED_EVENTS = [
  {
    sequence: 1,
    event: { method: 'turn.started', params: {} },
    elided: 'byte_limit',
  },
];
const NO_EVENTS: never[] = [];
const historyError = new Error('history read failed');
vi.mock('../components/conversation/useConversationController', () => ({
  useConversationController: () => ({
    transcript: {
      enabled: transcriptCase.current !== 'plain',
      events: transcriptCase.current === 'elided' ? ELIDED_EVENTS : NO_EVENTS,
      messages: STABLE_MESSAGES,
      loading: false,
      settled: true,
      hasMore: false,
      error: transcriptCase.current === 'failed' ? historyError : undefined,
      reload: reloadHistory,
    },
    turnInFlight: false,
    streamStatus: undefined,
  }),
}));
// Live-status observation settles on its own clock from reads this fixture
// never answers; the transcript's other props are what this file measures.
vi.mock('../contexts/work-observation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/work-observation')>()),
  useWorkObservation: () => undefined,
}));
// The person's Open and Settled record; unsupported unless a case settles it.
const workState = vi.hoisted(() => ({
  current: {
    supported: false,
    settled: {} as Record<string, string>,
    autoSettled: {} as Record<string, string>,
    query: { isError: false, refetch: () => {} },
    change: { isPending: false, mutate: () => {} },
  },
}));
vi.mock('../components/chat-dock/useConversationWorkState', () => ({
  useConversationWorkState: () => workState.current,
}));

import { ACPChatPanel } from '../components/acp-connections/ACPChatPanel';
import { ActiveChatsProvider } from '../contexts/ActiveChatsContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { PreviewProvider } from '../contexts/PreviewContext';

const SESSION_ID = 'acp-keystroke-session';

function clearChats() {
  for (const id of Object.keys(activeChatsStore.getSnapshot()))
    activeChatsStore.removeChat(id);
}

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PreviewProvider>
        <ActiveChatsProvider>
          <ACPChatPanel
            projectSlug="station"
            agentSlug="codex"
            tabId="tab-keystrokes"
          />
        </ActiveChatsProvider>
      </PreviewProvider>
    </QueryClientProvider>,
  );
}

// Mounting settles over a few commits: the lazy transcript, then the lazy
// composer, whose loading placeholder hands the transcript its scroll
// controls' element until the composer replaces it. Measure from there.
async function settledTranscriptRenders() {
  await screen.findByTestId('acp-composer');
  let previous = -1;
  while (previous !== transcriptRenders.count) {
    previous = transcriptRenders.count;
    await act(async () => {
      await vi.dynamicImportSettled();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  return transcriptRenders.count;
}

// Starts from the draft's first character: the terminal-session row's New
// chat depends on whether a draft exists, so the key that starts one may
// redraw the transcript once. Every later key must not.
async function typeDraft(text: string) {
  for (let end = 2; end <= text.length; end++) {
    act(() => {
      activeChatsStore.updateChat(SESSION_ID, { input: text.slice(0, end) });
    });
  }
  expect(screen.getByTestId('acp-composer').textContent).toBe(text);
}

beforeEach(() => {
  clearChats();
  sessionStorage.clear();
  sessionStorage.setItem('acp-tab-session:tab-keystrokes', SESSION_ID);
  activeChatsStore.initChat(SESSION_ID, {
    agentSlug: agentId('codex'),
    agentName: 'Codex',
    title: 'Coding tab',
  });
  activeChatsStore.updateChat(SESSION_ID, {
    conversationId: 'conversation-acp',
    projectSlug: 'station',
    messages: STABLE_MESSAGES,
    input: 'D',
  });
  transcriptCase.current = 'plain';
  transcriptRenders.count = 0;
});

afterEach(() => {
  cleanup();
  clearChats();
  workState.current = {
    supported: false,
    settled: {},
    autoSettled: {},
    query: { isError: false, refetch: () => {} },
    change: { isPending: false, mutate: () => {} },
  };
});

describe('coding-tab composer keys leave the transcript alone', () => {
  test('a live conversation', async () => {
    renderPanel();
    expect(await screen.findByTestId('acp-messages')).toBeTruthy();
    const settledRenders = await settledTranscriptRenders();

    await typeDraft('Draft a fix');

    expect(transcriptRenders.count).toBe(settledRenders);
  });

  test('a settled conversation keeps its footer without a redraw', async () => {
    workState.current = {
      ...workState.current,
      supported: true,
      settled: { 'conversation-acp': new Date(0).toISOString() },
    };
    const { container } = renderPanel();
    expect(await screen.findByTestId('acp-messages')).toBeTruthy();
    expect(
      container.querySelector('.settled-conversation-footer'),
    ).toBeTruthy();
    const settledRenders = await settledTranscriptRenders();

    await typeDraft('Draft a reopen');

    expect(transcriptRenders.count).toBe(settledRenders);
  });

  test('a conversation whose history failed keeps its notice without a redraw', async () => {
    transcriptCase.current = 'failed';
    renderPanel();
    expect(
      await screen.findAllByText('Session history is unavailable.'),
    ).not.toHaveLength(0);
    const settledRenders = await settledTranscriptRenders();

    await typeDraft('Draft a retry');

    expect(transcriptRenders.count).toBe(settledRenders);
  });

  test('a conversation with omitted details keeps its notice without a redraw', async () => {
    transcriptCase.current = 'elided';
    renderPanel();
    expect(
      await screen.findByText('Some recorded details are omitted'),
    ).toBeTruthy();
    const settledRenders = await settledTranscriptRenders();

    await typeDraft('Draft more detail');

    expect(transcriptRenders.count).toBe(settledRenders);
  });

  test('a change the transcript shows still redraws it', async () => {
    renderPanel();
    expect(await screen.findByTestId('acp-messages')).toBeTruthy();
    const settledRenders = await settledTranscriptRenders();

    act(() => {
      activeChatsStore.updateChat(SESSION_ID, { status: 'sending' });
    });

    expect(transcriptRenders.count).toBeGreaterThan(settledRenders);
  });
});
