/**
 * @vitest-environment jsdom
 *
 * archive#55: the STREAMING row renders reasoning through the shared
 * `ReasoningSection`, wired by `ChatMessageList`'s `renderReasoning`: it honours
 * the reader's show-reasoning setting, and the step opens only when the reader
 * opens it: while it is the latest thing the turn produced it reads Thinking
 * with its headline under it, and the headline folds once the answer starts.
 * The settled row's half of the same contract is
 * `ReasoningDisclosure.test.tsx`'s `MessageContent` cases.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ChatContentPart } from '../contexts/active-chats-state';

const REASONING = 'inspect the request compare the evidence choose the answer';
const viewport = vi.hoisted(() => ({ isMobile: false }));
vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => viewport.isMobile,
}));

vi.mock('../contexts/PreviewContext', () => ({
  usePreview: () => ({ openPreview: vi.fn() }),
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [{ slug: 'dev-agent', name: 'Dev Agent' }],
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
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

import { ChatMessageList } from '../components/chat/ChatMessageList';
import { __resetReasoningDisclosureIntents } from '../components/chat/ReasoningSection';
import { preloadToolCallBatch } from '../components/chat/ToolCallBatchBoundary';
import { activeChatsStore } from '../contexts/active-chats-store';

const SESSION = 'reasoning-streaming';

afterEach(() => {
  cleanup();
  activeChatsStore.removeChat(SESSION);
  __resetReasoningDisclosureIntents();
  viewport.isMobile = false;
});

/** What the live stream writes: the row reads it through the real store. */
function stream(parts: ChatContentPart[]) {
  activeChatsStore.updateChat(SESSION, {
    streamingMessage: {
      role: 'assistant',
      content: parts
        .filter((part) => part.type === 'text')
        .map((part) => part.content ?? '')
        .join(''),
      contentParts: parts,
    },
  });
}

function renderStreamingRow({
  parts,
  showReasoning,
}: {
  parts: ChatContentPart[];
  showReasoning: boolean;
}) {
  activeChatsStore.initChat(SESSION);
  stream(parts);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ChatMessageList
        activeSession={{
          id: SESSION,
          agentSlug: agentId('dev-agent'),
          agentName: 'Dev Agent',
          title: 'Reasoning',
          status: 'sending',
          messages: [],
          input: '',
          attachments: [],
          queuedMessages: [],
          inputHistory: [],
          createdAt: 1,
          updatedAt: 1,
          source: 'manual',
        }}
        fontSize={14}
        showReasoning={showReasoning}
      />
    </QueryClientProvider>,
  );
}

const reasoningPart = {
  type: 'reasoning',
  content: REASONING,
} as ChatContentPart;
const answerPart = {
  type: 'text',
  content: 'Here is the answer.',
} as ChatContentPart;

describe('the streaming row renders reasoning through ReasoningSection', () => {
  test.each([false, true])(
    'a step being thought is a closed Thinking row with its headline under it (phone: %s)',
    async (isMobile) => {
      viewport.isMobile = isMobile;
      renderStreamingRow({ parts: [reasoningPart], showReasoning: true });

      const summary = screen.getByRole('button', {
        name: 'Thinking · 9 words',
      });
      expect(summary.getAttribute('aria-expanded')).toBe('false');
      expect(document.querySelector('.reasoning-section__body')).toBeNull();
      expect(
        document.querySelector('.live-thought[data-open="true"]')?.textContent,
      ).toBe(REASONING);

      const grown = `${REASONING} carefully`;
      act(() => stream([{ type: 'reasoning', content: grown }]));
      expect(
        await screen.findByRole('button', { name: 'Thinking · 10 words' }),
      ).toBeTruthy();
      expect(
        document.querySelector('.live-thought[data-open="true"]')?.textContent,
      ).toBe(grown);
    },
  );

  test('once answer text streams in, the thought folds and the row leads with the headline', async () => {
    renderStreamingRow({ parts: [reasoningPart], showReasoning: true });
    expect(
      screen.getByRole('button', { name: 'Thinking · 9 words' }),
    ).toBeTruthy();

    // The same mounted row: the answer arrives on the stream after reasoning.
    // The live tail text reaches the row on the stream's throttled flush.
    act(() => stream([reasoningPart, answerPart]));

    await waitFor(() =>
      expect(screen.getByText('Here is the answer.')).toBeTruthy(),
    );
    // Closed, the row leads with the step's headline (here all of it).
    const closed = screen.getByRole('button', {
      name: `Reasoning: ${REASONING} · 9 words`,
    });
    expect(closed.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.reasoning-section__body')).toBeNull();
    expect(
      document.querySelector('.live-thought')?.getAttribute('data-open'),
    ).toBe('false');
  });

  test('the show-reasoning setting off hides it', () => {
    renderStreamingRow({ parts: [reasoningPart], showReasoning: false });

    expect(screen.queryByRole('button', { name: /Reasoning/ })).toBeNull();
    expect(screen.queryByText(REASONING)).toBeNull();
  });

  test('between calls, the live batch keeps the latest thought on screen', async () => {
    await preloadToolCallBatch();
    const call = (id: string): ChatContentPart =>
      ({
        type: 'tool-invocation',
        toolCallId: id,
        toolName: 'Bash',
        args: { command: `step ${id}` },
        state: 'completed',
        result: 'ok',
      }) as ChatContentPart;
    // Every call has finished; the agent is thinking about what to do next.
    renderStreamingRow({
      parts: [
        call('a'),
        { type: 'reasoning', content: 'Checking the output. Then more.' },
        call('b'),
      ] as ChatContentPart[],
      showReasoning: true,
    });
    await waitFor(() =>
      expect(
        document.querySelector('.live-thought[data-open="true"]')?.textContent,
      ).toBe('Checking the output.'),
    );
  });

  test('only the batch at the live edge keeps the thought; an earlier one does not', async () => {
    await preloadToolCallBatch();
    const call = (id: string): ChatContentPart =>
      ({
        type: 'tool-invocation',
        toolCallId: id,
        toolName: 'Bash',
        args: { command: `step ${id}` },
        state: 'completed',
        result: 'ok',
      }) as ChatContentPart;
    renderStreamingRow({
      parts: [
        { type: 'reasoning', content: 'Looking around first.' },
        call('a'),
        { type: 'text', content: 'Found it.' },
        { type: 'reasoning', content: 'Now checking the fix.' },
        call('b'),
      ] as ChatContentPart[],
      showReasoning: true,
    });
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('.live-thought')].map(
          (caption) => caption.textContent,
        ),
      ).toEqual(['Now checking the fix.']),
    );
  });

  test('a batch the answer already follows shows no thought', async () => {
    await preloadToolCallBatch();
    renderStreamingRow({
      parts: [
        { type: 'reasoning', content: 'Looking around first.' },
        {
          type: 'tool-invocation',
          toolCallId: 'a',
          toolName: 'Bash',
          args: { command: 'ls' },
          state: 'completed',
          result: 'ok',
        },
        { type: 'text', content: 'Here is the answer.' },
      ] as ChatContentPart[],
      showReasoning: true,
    });
    await waitFor(() =>
      expect(screen.getByText('Here is the answer.')).toBeTruthy(),
    );
    expect(document.querySelector('.tool-call-batch__summary')).not.toBeNull();
    expect(document.querySelector('.live-thought')).toBeNull();
  });
});
