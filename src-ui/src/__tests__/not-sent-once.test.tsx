/** @vitest-environment jsdom */
/**
 * A message whose answer got lost: this device calls it unsent, and Station,
 * which had it, says so as well. The chat shows it once, as Station's entry.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { QueuedMessages } from '../components/chat/QueuedMessages';
import { UnsentMessages } from '../components/chat/UnsentMessages';
import {
  ActiveChatsProvider,
  activeChatsStore,
  useActiveChatState,
} from '../contexts/ActiveChatsContext';
import { projectOutboundQueueEntries } from '../hooks/outboundQueueProjection';

const KEY = 'soup';
const TEXT = 'And a second soup';

/** What a chat shows of the person's messages: bubbles, records and queue. */
function Chat() {
  const chat = useActiveChatState('menu');
  return (
    <>
      {chat?.messages?.map((message) => (
        <p key={message.id} data-check={chat.deliveryChecks?.[KEY]}>
          {message.content}
        </p>
      ))}
      <UnsentMessages sessionId="menu" messages={chat?.unsentMessages ?? []} />
      <QueuedMessages
        sessionId="menu"
        messages={[]}
        held={{
          entries: [
            {
              conversationId: 'menu',
              clientTurnId: KEY,
              message: TEXT,
              kind: 'follow-up',
              ownedByCaller: true,
              state: 'refused',
              createdAt: '2026-12-28T00:00:00.000Z',
              updatedAt: '2026-12-28T00:00:01.000Z',
            },
          ],
          unavailable: false,
          removing: false,
          removalError: false,
          onRemove: vi.fn(),
          onRetry: vi.fn(),
        }}
        nextFirst
      />
    </>
  );
}

beforeEach(() => {
  activeChatsStore.initChat('menu', {
    agentSlug: 'codex',
    agentName: 'Codex',
    title: 'Menu',
  });
});
afterEach(() => {
  cleanup();
  activeChatsStore.removeChat('menu');
});

test.each([
  [
    'its bubble',
    {
      localSendKeys: [KEY],
      messages: [
        {
          id: 'm',
          role: 'user' as const,
          content: TEXT,
          clientId: KEY,
          timestamp: 1,
        },
      ],
    },
  ],
  [
    'its record in the chat',
    {
      unsentMessages: [{ id: KEY, content: TEXT, reason: 'No.', at: 1 }],
    },
  ],
])(
  '%s goes once Station has it: one message, and it says "Not sent"',
  (_, before) => {
    activeChatsStore.updateChat('menu', before);
    render(<Chat />, { wrapper: ActiveChatsProvider });
    const queue = screen.getByRole('button', { name: /pending message/ });
    fireEvent.click(queue);
    expect(screen.getAllByText(TEXT)).toHaveLength(2);
    // What `handOver` leaves behind.
    act(() =>
      projectOutboundQueueEntries([], { discarded: [KEY], accepted: [] }),
    );
    expect(screen.getAllByText(TEXT)).toHaveLength(1);
    const unsent = screen.getByRole('region', { name: 'Not sent' });
    expect(within(unsent).getByText(TEXT)).toBeTruthy();
    expect(queue.textContent).toContain('Not sent');
    expect(
      activeChatsStore.getSnapshot().menu?.deliveryChecks?.[KEY],
    ).toBeUndefined();
  },
);
