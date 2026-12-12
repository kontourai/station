/**
 * @vitest-environment jsdom
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/AgentsContext', () => ({
  // `agentEngineDescriptor({ slug: 'dev-agent' })` resolves this to
  // `{ name: 'Station' }` (no execution binding at all -> Station). If
  // either render still derived its engine chip from this live agent,
  // "Station" would render there.
  useAgents: () => [{ slug: 'dev-agent', name: 'Dev Agent' }],
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:3242' }),
}));

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('../hooks/useToolApproval', () => ({
  useToolApproval: () => vi.fn(),
}));

vi.mock('../hooks/useActiveChatSessions', () => ({
  useSendMessage: () => vi.fn(),
}));

vi.mock('../components/icons/UserIcon', () => ({
  UserIcon: () => <span aria-hidden="true">U</span>,
}));

vi.mock('../hooks/useStreamingContent', () => ({
  useStreamingContent: () => ({
    streamingText: 'Working on it…',
    hasContent: true,
    contentParts: [],
    contentRevision: 1,
  }),
}));

import { ChatMessageList } from '../components/chat/ChatMessageList';

const OWNER = { id: 'casey', label: 'Casey Example' };
const GAP = { state: 'unavailable', reason: 'not-reported-by-engine' } as const;
const STATION_GAP = {
  state: 'unavailable',
  reason: 'not-captured-by-station',
} as const;

function renderWithQueryClient(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

describe('turn attribution', () => {
  test('live and settled rows show the agent and owner without deriving an engine from the live binding', () => {
    const { container: streaming } = renderWithQueryClient(
      <ChatMessageList
        activeSession={{
          id: 'parity-streaming-session',
          agentSlug: agentId('dev-agent'),
          agentName: 'Dev Agent',
          title: 'Parity chat (streaming)',
          input: '',
          attachments: [],
          queuedMessages: [],
          inputHistory: [],
          status: 'sending',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          source: 'manual',
          messages: [],
        }}
        fontSize={14}
        showReasoning
        showToolDetails
        owner={OWNER}
      />,
    );

    const { container: persisted } = renderWithQueryClient(
      <ChatMessageList
        activeSession={{
          id: 'parity-persisted-session',
          agentSlug: agentId('dev-agent'),
          agentName: 'Dev Agent',
          title: 'Parity chat (persisted)',
          input: '',
          attachments: [],
          queuedMessages: [],
          inputHistory: [],
          status: 'idle',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          source: 'manual',
          messages: [
            {
              role: 'assistant',
              content: 'All done.',
              model: 'claude-3-5-sonnet-20241022',
              timestamp: 1,
            },
          ],
        }}
        fontSize={14}
        showReasoning
        showToolDetails
        owner={OWNER}
      />,
    );

    // Agent identity text is present, identically, on both rows.
    expect(within(streaming).getByText('Dev Agent')).toBeTruthy();
    expect(within(persisted).getByText('Dev Agent')).toBeTruthy();

    // Owner chip text is present, identically, on both rows.
    expect(within(streaming).getByText(/via Casey Example/)).toBeTruthy();
    expect(within(persisted).getByText(/via Casey Example/)).toBeTruthy();

    expect(within(streaming).queryByText('Station')).toBeNull();
    expect(within(persisted).queryByText('Station')).toBeNull();
  });

  test('station#1434: the settled row may state an engine the streaming row could not — an addition when the turn is observed, never a retraction or a correction', () => {
    const { container: streaming } = renderWithQueryClient(
      <ChatMessageList
        activeSession={{
          id: 'additive-streaming-session',
          agentSlug: agentId('dev-agent'),
          agentName: 'Dev Agent',
          title: 'Additive chat (streaming)',
          input: '',
          attachments: [],
          queuedMessages: [],
          inputHistory: [],
          status: 'sending',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          source: 'manual',
          messages: [],
        }}
        fontSize={14}
        showReasoning
        showToolDetails
        owner={OWNER}
      />,
    );

    const { container: persisted } = renderWithQueryClient(
      <ChatMessageList
        activeSession={{
          id: 'additive-persisted-session',
          agentSlug: agentId('dev-agent'),
          agentName: 'Dev Agent',
          title: 'Additive chat (persisted)',
          input: '',
          attachments: [],
          queuedMessages: [],
          inputHistory: [],
          status: 'idle',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          source: 'manual',
          messages: [
            {
              role: 'assistant',
              content: 'All done.',
              timestamp: 1,
              turnId: 'turn-7',
              // The turn's provenance envelope only exists once the turn
              // has a terminal event to fold, which is precisely why the
              // streaming row above can state nothing.
              provenance: {
                envelopeVersion: 1,
                sessionId: 'additive-persisted-session',
                turnId: 'turn-7',
                outcome: 'completed',
                observedAt: '2026-08-01T00:00:00.000Z',
                engine: {
                  state: 'observed',
                  value: { provider: 'claude' },
                  observedFrom: [
                    { eventId: 'e1', method: 'turn.completed' as const },
                  ],
                },
                requestedModel: GAP,
                reportedModel: GAP,
                tools: GAP,
                usage: GAP,
                routingReceipt: STATION_GAP,
                sources: STATION_GAP,
                trustReport: STATION_GAP,
              },
            },
          ],
        }}
        fontSize={14}
        showReasoning
        showToolDetails
        owner={OWNER}
      />,
    );

    // Streaming: no engine claim of any kind — not a different one, none.
    expect(streaming.querySelector('.engine-chip')).toBeNull();
    expect(within(streaming).queryByText('Claude Code')).toBeNull();
    // Settled with an observed envelope: the engine is finally knowable, and
    // the row says so. Nothing the streaming row asserted is withdrawn.
    expect(persisted.querySelector('.engine-chip')?.textContent).toBe(
      'Claude Code',
    );
    // The live-derivation shortcut stays closed on both rows.
    expect(within(streaming).queryByText('Station')).toBeNull();
    expect(within(persisted).queryByText('Station')).toBeNull();
  });
});
