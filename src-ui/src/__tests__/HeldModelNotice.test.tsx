/** @vitest-environment jsdom */
import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../contexts/ActiveChatsContext', () => ({
  useActiveChatActions: () => ({ updateChat: vi.fn() }),
  useActiveChatState: () => undefined,
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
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
  { id: 'claude-opus-4-1', name: 'Claude Opus 4.1', unlisted: true as const },
  { id: 'sonnet', name: 'Claude Sonnet 5.6' },
  { id: 'haiku', name: 'Haiku 5.5' },
];

const onModelHold = vi.fn();
let toolbar: HTMLDivElement;
beforeEach(() => {
  onModelHold.mockClear();
  toolbar = document.body.appendChild(document.createElement('div'));
});
afterEach(() => toolbar.remove());

function show(
  entries: ConversationInboxEntry[],
  held: Partial<HeldMessages> = {},
) {
  const onChooseModel = vi.fn();
  const openRef: { current: (() => void) | null } = { current: null };
  const list = (rows: ConversationInboxEntry[]) => (
    <QueuedMessages
      sessionId="chat"
      messages={[]}
      nextFirst
      queueToolbar={toolbar}
      openRef={openRef}
      onModelHold={onModelHold}
      held={{
        entries: rows,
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
    />
  );
  const view = render(list(entries));
  // As the chat's status does.
  act(() => openRef.current?.());
  return {
    choose: onChooseModel,
    update: (rows: ConversationInboxEntry[]) => view.rerender(list(rows)),
  };
}
const offers = () =>
  screen
    .getAllByRole('radio')
    .map((radio) => radio.closest('label')?.textContent);
const gone = { model: 'claude-opus-4-1', heldModel: 'claude-opus-4-1' };

test('a connection nobody answers at asks nothing: the messages go by themselves', () => {
  show([
    entry('a', { heldConnection: 'Ollama', position: 1 }),
    entry('b', { position: 2 }),
  ]);
  expect(onModelHold).toHaveBeenLastCalledWith({
    waiting: 2,
    connection: 'Ollama',
    canChoose: false,
  });
  expect(
    screen.getByText(
      'Ollama can’t be reached. These 2 go by themselves when it answers again.',
    ),
  ).toBeTruthy();
  expect(screen.queryAllByRole('radio')).toEqual([]);
});

describe('messages that wait for a model that is gone', () => {
  test('tell the chat how many wait and for what, and one answer moves them all', () => {
    const { choose } = show([
      entry('a', { ...gone, position: 1 }),
      entry('b', { model: 'claude-opus-4-1', position: 2 }),
      entry('c', { model: 'haiku', position: 3 }),
    ]);
    expect(onModelHold).toHaveBeenLastCalledWith({
      waiting: 3,
      model: 'Claude Opus 4.1',
      canChoose: true,
    });
    // The count in the message box leads to the same list.
    expect(screen.getByRole('button', { name: 'Waiting · 3' })).toBeTruthy();
    const list = screen.getByRole('dialog', { name: 'Waiting messages' });
    expect(
      within(list).getByRole('group', {
        name: 'Claude Opus 4.1 is no longer offered. Which model should answer?',
      }),
    ).toBeTruthy();
    expect(offers()).toEqual(['Claude Sonnet 5.6Suggested', 'Haiku 5.5']);
    fireEvent.click(screen.getByRole('radio', { name: 'Haiku 5.5' }));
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

  test('the nearest model comes first and is chosen', () => {
    show([entry('a', { ...gone, position: 1 })], {
      models: [
        { id: 'claude-haiku-5-5', name: 'Haiku 5.5' },
        { id: 'claude-opus-5-6', name: 'Opus 5.6' },
        { id: 'claude-opus-5', name: 'Opus 5' },
      ],
    });
    expect(offers()).toEqual(['Opus 5.6Suggested', 'Haiku 5.5', 'Opus 5']);
    expect(
      screen.getByRole<HTMLInputElement>('radio', { name: /Opus 5.6/ }).checked,
    ).toBe(true);
  });

  test('with no other model it promises no choice, and says what happens', () => {
    show([entry('a', { ...gone, position: 1 })], { models: [models[0]!] });
    expect(onModelHold).toHaveBeenLastCalledWith(
      expect.objectContaining({ canChoose: false }),
    );
    expect(
      screen.getByText(/No other model is available now/).textContent,
    ).toContain('Your messages go by themselves when Claude Opus 4.1 is back.');
    expect(screen.getByRole('link', { name: 'Open providers' })).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  test('the list closes once nothing waits for a model any more', () => {
    const { update } = show([entry('a', { ...gone, position: 1 })]);
    update([entry('a', { model: 'haiku', position: 1 })]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onModelHold).toHaveBeenLastCalledWith(undefined);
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
    const { choose } = show([entry('a', { ...gone, position: 1 })]);
    expect(onModelHold).toHaveBeenLastCalledWith(
      expect.objectContaining({ waiting: 1 }),
    );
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
    expect(onModelHold).toHaveBeenLastCalledWith(
      expect.objectContaining({ canChoose: false }),
    );
    expect(
      screen.getByRole('group', {
        name: 'Claude Opus 4.1 is no longer offered.',
      }),
    ).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
  });
});
