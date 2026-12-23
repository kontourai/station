/** @vitest-environment jsdom */
import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({ updateChat: vi.fn() }),
  useActiveChatState: () => undefined,
}));

import {
  type HeldMessages,
  QueuedMessages,
} from '../components/chat/QueuedMessages';

const entry = (
  key: string,
  patch: Partial<ConversationInboxEntry> = {},
): ConversationInboxEntry => ({
  conversationId: 'chat',
  clientTurnId: key,
  kind: 'follow-up',
  ownedByCaller: true,
  state: 'queued',
  message: `Message ${key}`,
  createdAt: '2026-12-23T08:00:00.000Z',
  updatedAt: '2026-12-23T08:00:00.000Z',
  ...patch,
});
const models = [
  { id: 'claude-opus-4-1', name: 'Opus 4.1', unlisted: true as const },
  { id: 'sonnet', name: 'Claude Sonnet 5.6' },
  { id: 'haiku', name: 'Haiku 5.5' },
];

function show(
  entries: ConversationInboxEntry[],
  held: Partial<HeldMessages> = {},
) {
  const onChooseModel = vi.fn();
  render(
    <QueuedMessages
      sessionId="chat"
      messages={[]}
      nextFirst
      held={{
        entries,
        unavailable: false,
        removing: false,
        removalError: false,
        onRemove: vi.fn(),
        onRetry: vi.fn(),
        onChooseModel,
        models,
        chatModel: 'claude-opus-4-1',
        ...held,
      }}
    />,
  );
  return onChooseModel;
}
const gone = { model: 'claude-opus-4-1', heldModel: 'claude-opus-4-1' };

describe('a queue held on a model that is gone', () => {
  test('says why with the list folded, and one action moves everything waiting', () => {
    const choose = show([
      entry('a', { ...gone, position: 1 }),
      entry('b', { model: 'claude-opus-4-1', position: 2 }),
      entry('c', { model: 'haiku', position: 3 }),
    ]);
    expect(
      screen.getByText(
        'Opus 4.1 is no longer offered. 3 messages are waiting, and new ones will wait too.',
      ),
    ).toBeTruthy();
    const picker = screen.getByLabelText('Model to use instead');
    expect(
      [...picker.querySelectorAll('option')].map(
        (option) => option.textContent,
      ),
    ).toEqual(['Sonnet 5.6', 'Haiku 5.5']);
    fireEvent.change(picker, { target: { value: 'haiku' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use for all 3' }));
    expect(choose).toHaveBeenCalledExactlyOnceWith(
      { key: 'a', held: 'claude-opus-4-1' },
      'haiku',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Only the first' }));
    expect(choose).toHaveBeenLastCalledWith(
      { key: 'a', held: 'claude-opus-4-1' },
      'haiku',
      false,
    );
  });

  test('names a waiting message’s model only when it is not the chat’s', () => {
    show([
      entry('a', { ...gone, position: 1 }),
      entry('b', { model: 'haiku', position: 2 }),
    ]);
    const rows = [...document.querySelectorAll('.queued-message--held')].map(
      (row) => row.textContent,
    );
    expect(rows.find((text) => text?.includes('Message b'))).toContain('Haiku');
    expect(rows.find((text) => text?.includes('Message a'))).not.toContain(
      'Opus 4.1',
    );
  });

  test('one message alone is sent by its pick', () => {
    const choose = show([entry('a', { ...gone, position: 1 })]);
    expect(
      screen.getByText(
        'Opus 4.1 is no longer offered. 1 message is waiting, and new ones will wait too.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Only the first' })).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Use for this message' }),
    );
    expect(choose).toHaveBeenCalledExactlyOnceWith(
      { key: 'a', held: 'claude-opus-4-1' },
      'sonnet',
      false,
    );
  });

  test('someone else’s held message says why, and offers no answer', () => {
    show([
      entry('a', {
        ...gone,
        position: 1,
        ownedByCaller: false,
        clientTurnId: undefined,
      }),
    ]);
    expect(screen.getByText(/is no longer offered/)).toBeTruthy();
    expect(screen.queryByLabelText('Model to use instead')).toBeNull();
  });
});
