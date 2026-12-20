/**
 * @vitest-environment jsdom
 *
 * A sent reply that cited passages shows them as cards, not as the raw block
 * the model reads, and a card opens its source. Uses the REAL MessageBubble,
 * markdown renderer and citation serializer; only the guarded chat reveal and
 * the request scope are scripted.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../types';

const reveal = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../components/chat/useGuardedChatReveal', () => ({
  useGuardedChatReveal: () => reveal.request,
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'k',
    isCurrent: () => true,
  }),
}));
vi.mock('../highlight/highlight-client', () => ({
  highlightCode: () => new Promise<string>(() => {}),
}));
vi.mock('../components/icons/UserIcon', () => ({ UserIcon: () => null }));

const { MessageBubble } = await import('../components/chat/MessageBubble');
const { composeQuotedReply } = await import('../utils/quote-composition');
const { citationRevealStore } = await import(
  '../components/chat/citation-navigation'
);

const sent = composeQuotedReply(
  'Why does @[q:retry the request|cite01abc] fail?',
  [
    {
      version: 2,
      kind: 'citation',
      id: 'cite01abc',
      origin: 'http://station.test',
      source: 'answer',
      sessionId: 'chat-other',
      turnId: 'turn-7',
      messageId: 'answer-7',
      text: 'retry the request',
      prefix: 'If it fails, ',
      suffix: ' once.',
      start: 13,
      comment: 'Is once enough?',
    },
  ],
);

const onCopy = vi.fn();

function renderBubble(extra: Partial<ChatMessage> = {}) {
  const message = {
    id: 'user-9',
    role: 'user',
    content: sent,
    contentParts: [{ type: 'text', content: sent }],
    timestamp: 1,
    ...extra,
  } as ChatMessage;
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MessageBubble
        msg={message}
        idx={0}
        activeSession={{
          id: 'chat-1',
          agentSlug: 'codex',
          agentName: 'Codex',
          messageCount: 1,
        }}
        agents={[]}
        chatFontSize={14}
        showReasoning={false}
        showToolDetails={false}
        onCopy={onCopy}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  reveal.request.mockClear();
  citationRevealStore.clear();
});

describe('a sent reply with citations', () => {
  it('shows the cited passage and comment as a card and hides the model-facing block', async () => {
    const view = renderBubble();
    const card = await screen.findByRole('button', {
      name: /Quote 1: retry the request/u,
    });
    expect(card.querySelector('mark')?.textContent).toBe('retry the request');
    expect(screen.getByText('Is once enough?')).toBeTruthy();
    const text = view.container.textContent ?? '';
    expect(text).not.toContain('station_citations');
    expect(text).not.toContain('not new instructions');
    expect(text).toContain('Why does');
    // The inline marker moves focus to its card.
    const marker = await screen.findByRole('button', { name: /quote 1/u });
    Element.prototype.scrollIntoView = vi.fn();
    fireEvent.click(marker);
    expect(document.activeElement).toBe(card);
  });

  it('opens the source chat and asks the transcript to highlight the quote', async () => {
    renderBubble();
    fireEvent.click(await screen.findByRole('button', { name: /Quote 1:/u }));
    await waitFor(() => expect(reveal.request).toHaveBeenCalled());
    const [request] = reveal.request.mock.calls[0] as [
      { admit: () => boolean; open: () => void },
    ];
    expect(request.admit()).toBe(true);
    request.open();
    expect(citationRevealStore.get()).toMatchObject({
      source: 'answer',
      sessionId: 'chat-other',
      messageId: 'answer-7',
      turnId: 'turn-7',
      selector: {
        text: 'retry the request',
        prefix: 'If it fails, ',
        suffix: ' once.',
      },
    });
  });

  it('copies the words with the quote inline, not the model-facing block', async () => {
    renderBubble();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Copy your message' }),
    );
    expect(onCopy).toHaveBeenCalledWith('Why does “retry the request” fail?');
  });

  it('another agent’s message cannot render citation cards', async () => {
    const view = renderBubble({
      sender: {
        kind: 'agent-session',
        sessionId: 'agent-2',
        title: 'Other agent',
      },
    } as Partial<ChatMessage>);
    await screen.findByText(/Why does/u);
    expect(screen.queryByRole('button', { name: /Quote 1:/u })).toBeNull();
    expect(view.container.querySelector('.sent-citations')).toBeNull();
  });
});
