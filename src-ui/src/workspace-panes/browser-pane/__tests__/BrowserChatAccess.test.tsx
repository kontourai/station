/** @vitest-environment jsdom */

import type { BrowserSessionView } from '@kontourai/station-contracts/workspace-browser-pane';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const shown = vi.hoisted(() => ({
  chat: undefined as
    | { ids: string[]; conversationId?: string; open: boolean }
    | undefined,
  titles: {} as Record<string, string>,
}));
vi.mock('../useActiveProjectChat', () => ({
  useActiveProjectChat: () => shown.chat,
  useChatTitle: (id?: string) => (id ? shown.titles[id] : undefined),
}));

import { BrowserChatAccess } from '../BrowserChatAccess';
import { type BrowserPaneApi, browserPaneKeys } from '../browserPaneApi';

const ID = 'bs_1';
const setChat = vi.fn();

beforeEach(() => {
  shown.chat = {
    ids: ['tab-1', 'conv-1'],
    conversationId: 'conv-1',
    open: true,
  };
  shown.titles = { 'conv-1': 'Fix the tide', 'conv-9': 'Page 2 repeats' };
  setChat.mockReset();
  setChat.mockImplementation(async (_id: string, chat: string | null) => ({
    browserSessionId: ID,
    ...(chat ? { threadId: chat } : {}),
  }));
});
afterEach(cleanup);

function mount(threadId?: string, narrow = false) {
  const client = new QueryClient();
  const key = browserPaneKeys.session('', ID);
  const session = {
    browserSessionId: ID,
    state: 'live',
    ...(threadId ? { threadId } : {}),
  } as BrowserSessionView;
  client.setQueryData(key, session);
  const view = (current: BrowserSessionView) => (
    <QueryClientProvider client={client}>
      <BrowserChatAccess
        api={{ setChat } as unknown as BrowserPaneApi}
        apiBase=""
        projectSlug="harbor"
        session={current}
        narrow={narrow}
      />
    </QueryClientProvider>
  );
  const { rerender, container } = render(view(session));
  return {
    container,
    /** Draw what the pane's own read holds now, as the pane does. */
    follow: () => rerender(view(client.getQueryData(key)!)),
    /** Draw another answer of the server about the same session. */
    set: (next: Partial<BrowserSessionView>) =>
      rerender(
        view({
          browserSessionId: ID,
          state: 'live',
          ...next,
        } as BrowserSessionView),
      ),
  };
}

describe('BrowserChatAccess', () => {
  test('taken back but not saved yet, it says so until it is', async () => {
    setChat.mockResolvedValue({ browserSessionId: ID, chatUnsaved: true });
    const pane = mount('conv-1');
    fireEvent.click(screen.getByRole('button', { name: 'Take it back' }));
    await waitFor(() => {
      pane.follow();
      expect(screen.getByRole('status').textContent).toBe(
        'Taken back, but not saved yet. Station keeps trying.',
      );
    });
    expect(screen.getByRole('status').className).toBe(
      'browser-pane__access-notice',
    );
    // Also with no chat selected, where there's nothing else to say.
    shown.chat = undefined;
    pane.follow();
    expect(screen.getByRole('status').textContent).toContain('not saved yet');
    expect(screen.queryByRole('button')).toBeNull();
    // Saved: the line stays, so the page below it does not move.
    pane.set({});
    expect(screen.getByRole('status').textContent).toBe(
      'Only you can use this Browser',
    );
    expect(screen.getByRole('status').className).toBe('');
  });

  test('shared again but not saved yet, it says so as well', () => {
    const pane = mount('conv-1');
    pane.set({ threadId: 'conv-1', chatUnsaved: true });
    expect(screen.getByRole('status').textContent).toBe(
      'Shared, but not saved yet. Station keeps trying.',
    );
    expect(screen.getByRole('button', { name: 'Take it back' })).toBeTruthy();
    pane.set({ threadId: 'conv-1' });
    expect(screen.getByRole('status').textContent).toBe(
      'This chat can use this Browser',
    );
  });

  test('one press lets this chat use a person’s Browser, and one takes it back', async () => {
    const pane = mount();
    expect(screen.getByRole('status').textContent).toBe(
      'Only you can use this Browser',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Let this chat use it' }),
    );
    await waitFor(() => expect(setChat).toHaveBeenCalledWith(ID, 'conv-1'));
    await waitFor(() => {
      pane.follow();
      expect(screen.getByRole('status').textContent).toBe(
        'This chat can use this Browser',
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Take it back' }));
    await waitFor(() => expect(setChat).toHaveBeenLastCalledWith(ID, null));
    await waitFor(() => {
      pane.follow();
      expect(screen.getByRole('status').textContent).toBe(
        'Only you can use this Browser',
      );
    });
  });

  test('another chat’s Browser names it, and can only be taken back', async () => {
    mount('conv-9');
    expect(screen.getByRole('status').textContent).toBe(
      'The chat “Page 2 repeats” can use this Browser',
    );
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Take it back' }));
    await waitFor(() => expect(setChat).toHaveBeenCalledWith(ID, null));
    cleanup();

    shown.titles = {};
    mount('conv-9');
    expect(screen.getByRole('status').textContent).toBe(
      'Another chat can use this Browser',
    );
  });

  test('“this chat” is said only of a chat in view; a folded one is named', async () => {
    shown.chat = { ...shown.chat!, open: false };
    mount();
    const offer = screen.getByRole('button');
    expect(offer.textContent).toBe('Let “Fix the tide” use it');
    fireEvent.click(offer);
    await waitFor(() => expect(setChat).toHaveBeenCalledWith(ID, 'conv-1'));
    cleanup();

    mount('conv-1');
    expect(screen.getByRole('status').textContent).toBe(
      'The chat “Fix the tide” can use this Browser',
    );
    cleanup();

    // Without its name there is nothing honest to put on the button.
    shown.titles = {};
    mount();
    expect(screen.getByRole('status').textContent).toBe(
      'Only you can use this Browser',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a phone says it in fewer words, so that more of the name is left', () => {
    mount('conv-9', true);
    expect(screen.getByRole('status').textContent).toBe(
      '“Page 2 repeats” can use it',
    );
  });

  test('a chat with no message yet is told what to do; with no chat selected it can only be taken back', () => {
    shown.chat = { ids: ['tab-1'], open: true };
    mount();
    expect(screen.getByRole('status').textContent).toBe(
      'Send a message in this chat to let it use this Browser.',
    );
    expect(screen.getByRole<HTMLButtonElement>('button').disabled).toBe(true);
    cleanup();

    shown.chat = undefined;
    expect(mount().container.textContent).toBe('');
    cleanup();
    mount('conv-9');
    expect(screen.getByRole('button').textContent).toBe('Take it back');
  });

  test('a failed press says so in the same line and can be pressed again', async () => {
    setChat.mockRejectedValueOnce(new Error('offline'));
    mount();
    const press = () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'Let this chat use it' }),
      );
    press();
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        'That didn’t work. Try again.',
      ),
    );
    press();
    await waitFor(() => expect(setChat).toHaveBeenCalledTimes(2));
  });
});
