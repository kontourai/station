/** @vitest-environment jsdom */
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { activeChatsStore } from '../../../contexts/active-chats-store';
import { applyConversationNames, CHAT_NAMES_KEY } from '../conversationNames';

const AUTOMATIC = 'Draft the release notes for Friday';
const session = (displayTitle: string, named = false) => ({
  conversationId: 'conv-1',
  displayTitle,
  ...(named ? { titleSource: 'user' as const } : {}),
});
const listed = (title: string, titleSource: 'user' | 'prompt') => ({
  id: 'conv-1',
  title,
  titleSource,
});

describe('applyConversationNames', () => {
  const open = (id: string, conversationId: string, title: string) => {
    activeChatsStore.initChat(id, {
      agentSlug: 'dev',
      agentName: 'Dev',
      title,
    });
    activeChatsStore.assignConversationId(id, conversationId);
  };
  const title = (id: string) => activeChatsStore.getSnapshot()[id]?.title;
  afterEach(() => {
    sessionStorage.clear();
    for (const id of Object.keys(activeChatsStore.getSnapshot()))
      activeChatsStore.removeChat(id);
  });

  test('titles the open chat it belongs to, and only while a person’s name', () => {
    const client = new QueryClient();
    open('mine', 'conv-1', AUTOMATIC);
    open('other', 'conv-2', 'Another chat');

    // An automatic title from the server never replaces what a chat shows.
    applyConversationNames(client, [session('Generated title')]);
    expect(title('mine')).toBe(AUTOMATIC);

    applyConversationNames(client, [session('Friday notes', true)]);
    expect([title('mine'), title('other')]).toEqual([
      'Friday notes',
      'Another chat',
    ]);
    // Cleared, on this device or another.
    applyConversationNames(client, [session('Generated title')]);
    expect(title('mine')).toBe('Generated title');
    applyConversationNames(client, [session('Later title')]);
    expect(title('mine')).toBe('Generated title');
  });

  test('a chat reopened with a name cleared meanwhile takes the automatic title', () => {
    const client = new QueryClient();
    applyConversationNames(client, [session('Friday notes', true)]);
    expect(sessionStorage.getItem(CHAT_NAMES_KEY)).toContain('Friday notes');
    open('reopened', 'conv-1', 'Friday notes');
    applyConversationNames(client, [session(AUTOMATIC)]);
    expect(title('reopened')).toBe(AUTOMATIC);
  });

  test('reads a list still showing the old title again, once for each title', () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const reads = () =>
      invalidate.mock.calls.filter(
        ([filter]) => filter?.queryKey?.[0] === 'conversation-inventory',
      ).length;
    const show = (item: ReturnType<typeof listed>) =>
      client.setQueryData(['conversation-inventory'], {
        pages: [{ items: [item] }],
      });
    show(listed(AUTOMATIC, 'prompt'));
    applyConversationNames(client, [session('Notes one', true)]);
    applyConversationNames(client, [session('Notes one', true)]);
    expect(reads()).toBe(1);
    show(listed('Notes one', 'user'));
    applyConversationNames(client, [session('Notes one', true)]);
    expect(reads()).toBe(1);
    // Cleared elsewhere: the list still carries the name.
    applyConversationNames(client, [session(AUTOMATIC)]);
    expect(reads()).toBe(2);
    // Two automatic titles that differ are not this module's to settle.
    show(listed(AUTOMATIC, 'prompt'));
    applyConversationNames(client, [session('Generated')]);
    expect(reads()).toBe(2);
  });
});
