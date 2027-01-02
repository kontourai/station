import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { expect, test } from 'vitest';
import { chatOf } from '../chat-of';
import type { KeyedRow, NeedsYouEntry } from '../inbox-lists';

const request = (id: string, title: string): KeyedRow<NeedsYouEntry> => ({
  key: id,
  item: {
    kind: 'request',
    item: {
      id,
      kind: 'needs_input',
      title,
      createdAt: '2026-12-08T12:00:00Z',
      updatedAt: '2026-12-08T12:00:00Z',
      sessionId: 'menu',
      source: { threadId: 'menu' },
      openHref: '/',
    } as AttentionItem,
  },
});
const parts = [
  { kind: 'project', label: 'Project', value: 'Kitchen' },
  { kind: 'chat', label: 'Chat', value: 'Menu for tomorrow' },
] as const;

test('a card is named after its chat, and its place does not repeat the name', () => {
  const chat = chatOf([request('a', 'Which soup?'), request('b', 'Bread?')], {
    forAttention: () => parts,
    // Only the second entry's session is read already.
    chatName: ({ id }) => (id === 'b' ? 'Menu for tomorrow' : undefined),
  });
  expect(chat.name).toBe('Menu for tomorrow');
  expect(chat.context.map(({ value }) => value)).toEqual(['Kitchen']);
});

test('what an entry asks is never taken for the name of its chat', () => {
  expect(
    chatOf([request('a', 'Which soup?')], {
      forAttention: () => [],
      chatName: () => undefined,
    }),
  ).toEqual({ name: undefined, href: '/', context: [] });
});
