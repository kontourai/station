// @vitest-environment jsdom
import type { ConversationDeletionPreview } from '@kontourai/station-contracts/orchestration';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chatDraftsStore } from '../../../contexts/chat-drafts-store';
import { ChatDeleteConfirm } from '../ChatDeleteConfirm';
import { describeChatDeletion } from '../chat-deletion-lines';

const remove = vi.hoisted(() => vi.fn());
const answer = vi.hoisted(() => ({
  now: { data: undefined as unknown, isError: false, gone: false },
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useDeleteConversationMutation: () => ({ mutateAsync: vi.fn() }),
  useDeleteChatMutation: () => ({ mutateAsync: remove }),
  useConversationDeletionPreviews: (ids: readonly string[]) =>
    ids.map(() => answer.now),
}));

const ORDINARY: ConversationDeletionPreview = {
  conversationId: 'claude:1',
  engineCopy: 'deleted',
  subagentChats: 0,
  waitingMessages: 0,
  automations: [],
  closedTasks: [],
  otherStations: [],
};
const lines = (over: Partial<ConversationDeletionPreview>, engine?: string) =>
  describeChatDeletion([{ preview: { ...ORDINARY, ...over }, engine }]);

describe('what the question names', () => {
  it('is short for an ordinary chat, and nothing of it stays', () => {
    expect(lines({}, 'Claude Code')).toEqual({
      forGood: true,
      gone: [
        { icon: 'message', label: 'Its messages and files' },
        { icon: 'engine', label: 'Claude Code’s own copy' },
      ],
      stops: [],
      stays: [],
    });
  });

  it.each([
    ['other-messages', 'Not every message in it came from Station.'],
    ['began-outside', 'It began outside Station.'],
    ['not-found', 'Station didn’t find it.'],
    ['unreadable', 'Station couldn’t check it.'],
  ] as const)(
    'says why Claude Code’s copy stays, and what becomes of it: %s',
    (engineCopyStays, why) => {
      const { gone, stays } = lines(
        { engineCopy: 'stays', engineCopyStays },
        'Claude Code',
      );
      expect(gone).toHaveLength(1);
      expect(stays).toEqual([
        {
          icon: 'engine',
          label: 'Claude Code’s own copy',
          note: `${why} Claude Code clears old chats itself, after 30 days unless you changed that.`,
        },
      ]);
    },
  );

  it('promises nothing for an engine whose habits it does not know', () => {
    const copy = { engineCopy: 'stays', engineCopyStays: 'no-way' } as const;
    expect(lines(copy, 'Codex').stays).toEqual([
      {
        icon: 'engine',
        label: 'Codex’s own copy',
        note: 'Station can’t delete it there.',
      },
    ]);
  });

  it('names the original of a copied chat once, as staying', () => {
    expect(
      lines(
        {
          copiedFrom: 'claude',
          engineCopy: 'stays',
          engineCopyStays: 'began-outside',
        },
        'Claude Code',
      ),
    ).toMatchObject({
      gone: [{ label: 'Station’s copy of its messages and files' }],
      stays: [{ label: 'The original in Claude Code' }],
    });
  });

  it('says that a chat somebody went on with stays, and which', () => {
    const copied = { copiedFrom: 'claude', engineCopy: 'stays' } as const;
    expect(
      lines({ ...copied, continuedChats: ['Harbour plan'] }, 'Claude Code')
        .stays,
    ).toContainEqual({
      icon: 'message',
      label: 'The chat continued from it',
      note: expect.stringContaining('Harbour plan'),
    });
    expect(
      lines({ ...copied, continuedChats: ['One', 'Two'] }).stays,
    ).toContainEqual(
      expect.objectContaining({ label: 'The 2 chats continued from it' }),
    );
  });

  it('says that copies from a failed update can still hold it, and where only to whom may see them', () => {
    const label = 'Copies of older data from a failed update';
    expect(lines({ olderDataCopies: 'somewhere' }).stays).toEqual([
      { icon: 'folder', label, note: 'They can still contain this chat' },
    ]);
    expect(lines({ olderDataCopies: 'in-updates' }).stays).toEqual([
      {
        icon: 'folder',
        label,
        note: 'They can still contain this chat (see Updates)',
      },
    ]);
    // Once for several chats, not once for each.
    const preview = { ...ORDINARY, olderDataCopies: 'somewhere' as const };
    expect(describeChatDeletion([{ preview }, { preview }]).stays).toEqual([
      { icon: 'folder', label, note: 'They can still contain these chats' },
    ]);
  });

  it('says "for good" only where Station was asked and keeps no older data', () => {
    expect(lines({}).forGood).toBe(true);
    expect(lines({ olderDataCopies: 'somewhere' }).forGood).toBe(false);
    expect(describeChatDeletion([], 2).forGood).toBe(false);
  });

  it('points at a separate copy only when something in it could be lost sight of', () => {
    const path = '/work/copy';
    const [copy] = lines({
      separateCopies: [{ path, uncommittedChanges: true }],
    }).stays;
    expect(copy).toEqual({
      icon: 'folder',
      label: 'Its separate copy, with changes that aren’t committed',
      note: path,
      caution: true,
    });
    for (const quiet of [{ path }, { path, uncommittedChanges: false }])
      expect(lines({ separateCopies: [quiet] }).stays[0]).toMatchObject({
        label: 'Its separate copy of the repository',
        note: path,
      });
  });
});

describe('the question', () => {
  const onClose = vi.fn();
  const onDeleted = vi.fn();
  const ask = () => (
    <ChatDeleteConfirm
      chats={[
        {
          kind: 'kept',
          rowId: 'row',
          threadId: 'claude:1',
          title: 'Invoice export',
        },
      ]}
      onClose={onClose}
      onDeleted={onDeleted}
    />
  );
  beforeEach(() => {
    vi.clearAllMocks();
    remove.mockReset();
    answer.now = { data: ORDINARY, isError: false, gone: false };
  });
  const button = (name: string) =>
    screen.getByRole<HTMLButtonElement>('button', { name });

  it('can be answered only once Station has said what goes', () => {
    answer.now = { data: undefined, isError: false, gone: false };
    const { rerender } = render(ask());
    expect(button('Delete chat').disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('Checking');
    answer.now = { data: undefined, isError: true, gone: false };
    rerender(ask());
    expect(button('Delete chat').disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('trying again');
    answer.now = { data: ORDINARY, isError: false, gone: false };
    rerender(ask());
    expect(button('Delete chat').disabled).toBe(false);
  });

  it('shows the engine’s own mark beside its copy', () => {
    const { gone } = describeChatDeletion([
      { preview: ORDINARY, engine: 'Claude Code', engineId: 'claude' },
    ]);
    expect(gone.map(({ engineId }) => engineId)).toEqual([undefined, 'claude']);
  });

  it('does not call it gone for good while older data can still hold it', () => {
    const { rerender } = render(ask());
    expect(screen.getByRole('region', { name: 'Gone for good' })).toBeTruthy();
    answer.now.data = { ...ORDINARY, olderDataCopies: 'somewhere' };
    rerender(ask());
    expect(
      screen.getByRole('region', { name: 'Gone from Station' }),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Gone for good' })).toBeNull();
  });

  it('deletes the chat and closes', async () => {
    remove.mockResolvedValue({ outcome: 'finishing' });
    render(ask());
    fireEvent.click(button('Delete chat'));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(new Set()));
    expect(remove.mock.calls).toEqual([['claude:1']]);
  });

  it('says what is left of a deleted chat when waiting does not help', async () => {
    const left = 'The file that holds your older chats is damaged.';
    remove.mockResolvedValue({ outcome: 'finishing', left });
    render(ask());
    fireEvent.click(button('Delete chat'));
    const dialog = await screen.findByRole('dialog', {
      name: '“Invoice export” is deleted',
    });
    expect(dialog.textContent).toContain(left);
    expect(onDeleted).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Delete chat' })).toBeNull();
    fireEvent.click(button('Close'));
    expect(onDeleted).toHaveBeenCalledWith(new Set());
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('deletes every chat, also after one that leaves something behind', async () => {
    const left = 'The file that holds your older chats is damaged.';
    remove.mockImplementation(async (id: string) => ({
      outcome: 'finishing',
      ...(id === 'claude:1' && { left }),
    }));
    render(
      <ChatDeleteConfirm
        chats={['claude:1', 'claude:2', 'claude:3'].map((threadId) => ({
          kind: 'kept',
          rowId: threadId,
          threadId,
          title: threadId,
        }))}
        onClose={onClose}
        onDeleted={onDeleted}
      />,
    );
    fireEvent.click(button('Delete chats'));
    const dialog = await screen.findByRole('dialog', { name: 'Deleted' });
    expect(dialog.textContent).toContain(left);
    expect(remove.mock.calls).toEqual([
      ['claude:1'],
      ['claude:2'],
      ['claude:3'],
    ]);
  });

  it('takes the unsent text with it, and keeps it when nothing was deleted', async () => {
    chatDraftsStore.set('claude:1', 'Half a thought');
    remove.mockRejectedValueOnce(new Error('This chat is working.'));
    remove.mockResolvedValue({ outcome: 'finishing' });
    render(ask());
    fireEvent.click(button('Delete chat'));
    await screen.findByRole('alert');
    expect(chatDraftsStore.get('claude:1')).toBe('Half a thought');
    fireEvent.click(button('Delete chat'));
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(chatDraftsStore.get('claude:1')).toBe('');
  });

  it('stays open with the reason when it fails', async () => {
    remove.mockRejectedValue(new Error('This chat is working.'));
    render(ask());
    fireEvent.click(button('Delete chat'));
    expect((await screen.findByRole('alert')).textContent).not.toBe('');
    expect(onDeleted).not.toHaveBeenCalled();
    expect(button('Delete chat').disabled).toBe(false);
  });

  it('offers no Delete for a chat that stays, and says what to do', () => {
    const message = 'This chat leads the Task “Export”. Mark it done first.';
    answer.now.data = {
      ...ORDINARY,
      refusal: { code: 'chat_leads_task', message },
    };
    render(ask());
    const dialog = screen.getByRole('alertdialog', {
      name: '“Invoice export” can’t be deleted now',
    });
    expect(dialog.textContent).toContain(message);
    expect(screen.queryByRole('button', { name: 'Delete chat' })).toBeNull();
    fireEvent.click(button('Close'));
    expect(onClose).toHaveBeenCalled();
  });

  it('says so when it was deleted somewhere else meanwhile', () => {
    answer.now = { data: undefined, isError: true, gone: true };
    render(ask());
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'This chat is gone already.',
    );
  });
});
