// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  source: vi.fn(),
  reveal: vi.fn(),
  current: true,
}));
vi.mock('@kontourai/station-sdk/quote-source', () => ({
  getAssistantQuoteSource: mocks.source,
}));
vi.mock('../../../../contexts/ApiBaseContext', async (original) => ({
  ...(await original<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    isCurrent: () => mocks.current,
  }),
}));
vi.mock('../../../../lib/chat-message-link', () => ({
  revealChatMessage: mocks.reveal,
}));
vi.mock('../../../../components/chat/useGuardedChatReveal', () => ({
  useGuardedChatReveal:
    () => (request: { admit(): boolean; open(): void; after?(): void }) => {
      if (!request.admit()) return;
      request.open();
      request.after?.();
    },
}));

import { navigationStore } from '../../../../contexts/navigation-store';
import { ReviewCommentsRail } from '../ReviewCommentsRail';
import { ReviewLeadNote } from '../ReviewLeadNote';
import { ReviewThreadCard } from '../ReviewThreadCard';
import { thread } from './review-fixtures';

const navigate = vi.spyOn(navigationStore, 'navigate');

const turn = {
  agentName: 'Review lead',
  sessionId: 'lead-session',
  turnId: 'turn-4',
  state: 'finished' as const,
};
beforeEach(() => {
  navigate.mockImplementation(() => {});
  mocks.current = true;
  mocks.source.mockResolvedValue({ messageId: 'answer-4' });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('opens the chat at the exact answer to this comment', async () => {
  render(<ReviewLeadNote turn={turn} />);
  expect(screen.getByRole('status').textContent).toBe(
    'Review lead finished without replying here',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
  await waitFor(() => expect(mocks.reveal).toHaveBeenCalledWith('answer-4'));
  expect(mocks.source.mock.calls[0]!.slice(1, 3)).toEqual([
    'lead-session',
    'turn-4',
  ]);
  expect(navigate).toHaveBeenCalledWith(window.location.pathname, {
    chat: 'lead-session',
  });
});

it('still opens the chat when the turn left no answer to land on', async () => {
  mocks.source.mockRejectedValue(new Error('Quote source unavailable'));
  render(<ReviewLeadNote turn={{ ...turn, state: 'stopped' }} />);
  expect(screen.getByRole('status').textContent).toBe(
    'Review lead stopped before replying here',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
  await waitFor(() => expect(navigate).toHaveBeenCalled());
  expect(mocks.reveal).not.toHaveBeenCalled();
});

it('opens nothing once the Station changed while it looked', async () => {
  let answer!: (value: { messageId: string }) => void;
  mocks.source.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  render(<ReviewLeadNote turn={turn} />);
  fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
  mocks.current = false;
  answer({ messageId: 'answer-4' });
  await waitFor(() =>
    expect(
      (screen.getByRole('button', { name: 'Open chat' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  expect(navigate).not.toHaveBeenCalled();
});

const actions = () => ({
  draftScope: 'station-1:account-1',
  resolveAuthor: () => ({ name: 'Reviewer' }),
  onReply: vi.fn(),
  onResolve: vi.fn(),
  onReopen: vi.fn(),
  onSend: vi.fn(),
});
const sent = {
  ...thread('sent', 4, ['comment', 'sent']),
  deliveryStatus: 'confirmed' as const,
};
const chatOnly = { agentName: 'Review lead', canReply: false };
const replies = { agentName: 'Review lead', canReply: true };

it('says so on the comment only once the turn it went to has ended', () => {
  const props = { ...actions(), lead: chatOnly };
  const { rerender } = render(<ReviewThreadCard thread={sent} {...props} />);
  expect(screen.getByRole('img', { name: 'Received' })).toBeTruthy();
  expect(screen.queryByText(/without replying here/)).toBeNull();
  rerender(
    <ReviewThreadCard
      thread={{ ...sent, leadTurn: { ...turn, state: 'working' } }}
      {...props}
    />,
  );
  expect(screen.getByText(/^Sent to Review lead/)).toBeTruthy();
  expect(screen.queryByText(/without replying here/)).toBeNull();
  rerender(
    <ReviewThreadCard thread={{ ...sent, leadTurn: turn }} {...props} />,
  );
  expect(
    screen.getByText('Review lead finished without replying here'),
  ).toBeTruthy();
  expect(screen.queryByText(/^Sent to/)).toBeNull();
  // Sending again could not bring an answer here either.
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Resolve thread 4' }));
  expect(props.onResolve).toHaveBeenCalledWith('sent');
});

it('offers Retry only for a lead that can reply in the comment', () => {
  const props = { ...actions(), lead: replies };
  render(<ReviewThreadCard thread={{ ...sent, leadTurn: turn }} {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(props.onSend).toHaveBeenCalledWith(['sent'], 'send');
});

it('keeps Resolve reachable beside Retry', async () => {
  const resolve = vi.fn();
  render(<ReviewLeadNote turn={turn} onRetry={vi.fn()} onResolve={resolve} />);
  fireEvent.click(screen.getByRole('button', { name: 'More comment actions' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Resolve' }));
  expect(resolve).toHaveBeenCalled();
});

it('says where the answer will be before sending, for a lead that cannot reply', () => {
  const props = {
    ...actions(),
    threads: [thread('open-1', 1)],
    counts: { open: 1, outdated: 0, resolved: 0 },
    artifactKey: 'plan',
  };
  const line =
    "Review lead gets these comments but can't reply here. Look for its answer in Chat.";
  const { rerender } = render(
    <ReviewCommentsRail {...props} lead={chatOnly} />,
  );
  expect(screen.getByText(line)).toBeTruthy();
  expect(
    (screen.getByRole('button', { name: 'Send 1' }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  rerender(<ReviewCommentsRail {...props} lead={replies} />);
  expect(screen.queryByText(line)).toBeNull();
  rerender(<ReviewCommentsRail {...props} threads={[sent]} lead={chatOnly} />);
  expect(screen.queryByText(line)).toBeNull();
});
