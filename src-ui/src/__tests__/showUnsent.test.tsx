// @vitest-environment jsdom
import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({ updateChat: vi.fn() }),
  useActiveChatState: () => undefined,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));

import { QueuedMessages } from '../components/chat/QueuedMessages';
import { showUnsent, takeShowUnsent } from '../lib/showUnsent';

const entry = (
  key: string,
  patch: Partial<ConversationInboxEntry> = {},
): ConversationInboxEntry => ({
  conversationId: 'ferry',
  clientTurnId: key,
  kind: 'follow-up',
  state: 'refused',
  reason: 'OpenCode is off.',
  message: `Message ${key}`,
  ownedByCaller: true,
  createdAt: '2026-12-27T10:00:00.000Z',
  updatedAt: '2026-12-27T10:00:00.000Z',
  ...patch,
});
const waiting = (key: string, position = 1) =>
  entry(key, { state: 'queued', reason: undefined, position });

function Chat({
  entries,
  reading = false,
  sessionId = 'tab',
  conversationId = 'ferry',
  hidden = false,
}: {
  entries: ConversationInboxEntry[];
  reading?: boolean;
  sessionId?: string;
  conversationId?: string;
  hidden?: boolean;
}) {
  return (
    <div hidden={hidden}>
      <QueuedMessages
        key={sessionId}
        sessionId={sessionId}
        conversationId={conversationId}
        messages={[]}
        nextFirst
        queueToolbar={toolbar}
        pendingSteerTarget={aboveTheBox}
        held={{
          entries,
          reading,
          unavailable: false,
          removing: false,
          removalError: false,
          onRemove: vi.fn(),
          onRetry: vi.fn(),
        }}
      />
    </div>
  );
}
let toolbar: HTMLDivElement;
/** Where the chat draws a Steer that was turned down. */
let aboveTheBox: HTMLDivElement;
const list = () => screen.queryByRole('dialog', { name: 'Waiting messages' });
const press = (chat: string) => act(() => showUnsent(chat));
const pointsAt = (text: string) =>
  expect(document.activeElement?.textContent).toContain(text);

beforeEach(() => {
  toolbar = document.createElement('div');
  aboveTheBox = document.createElement('div');
  document.body.append(aboveTheBox, toolbar);
});
afterEach(() => {
  cleanup();
  toolbar.remove();
  aboveTheBox.remove();
  takeShowUnsent('ferry', 'ferry');
  vi.useRealTimers();
});

test('phone: a chat that stands behind the list and is only uncovered', () => {
  const entries = [waiting('later'), entry('lost')];
  const { rerender } = render(<Chat entries={entries} hidden />);
  expect(list()).toBeNull();
  press('ferry');
  rerender(<Chat entries={entries} />);
  expect(list()).toBeTruthy();
  pointsAt('Message lost');
});

test('computer: the chat is open already, and pressing again shows a list that was closed by hand', () => {
  render(<Chat entries={[entry('lost')]} />);
  press('ferry');
  pointsAt('Message lost');
  fireEvent.click(
    screen.getByRole('button', { name: 'Close waiting messages' }),
  );
  expect(list()).toBeNull();
  press('tab');
  expect(list()).toBeTruthy();
  pointsAt('Message lost');
});

test('the dock was closed, or another chat was open: it waits for the chat and for its messages', () => {
  const { rerender } = render(
    <Chat entries={[entry('other')]} sessionId="b" conversationId="harbour" />,
  );
  press('ferry');
  expect(list()).toBeNull();
  rerender(<Chat entries={[]} reading />);
  expect(list()).toBeNull();
  rerender(<Chat entries={[waiting('later'), entry('lost')]} />);
  expect(list()).toBeTruthy();
  pointsAt('Message lost');
});

test('only the reader’s own unsent message opens it', () => {
  render(
    <Chat
      entries={[waiting('later'), entry('theirs', { ownedByCaller: false })]}
    />,
  );
  press('ferry');
  expect(list()).toBeNull();
});

test('a Steer that was turned down is pointed at where it stands', () => {
  render(<Chat entries={[entry('steer', { kind: 'steer' })]} />);
  press('ferry');
  expect(list()).toBeNull();
  pointsAt('Message steer');
});

test('nothing opens later: another chat was opened first, or the chat never came', () => {
  vi.useFakeTimers();
  press('ferry');
  vi.advanceTimersByTime(5_000);
  const { rerender } = render(
    <Chat entries={[]} sessionId="b" conversationId="harbour" />,
  );
  rerender(<Chat entries={[entry('lost')]} />);
  expect(list()).toBeNull();
  cleanup();

  press('ferry');
  vi.advanceTimersByTime(61_000);
  render(<Chat entries={[entry('lost')]} />);
  expect(list()).toBeNull();
});
