/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * Side chats in History (the `side-chats` Feature Preview), with the real
 * History list and the real conversation row. Only the inventory the list is
 * built from is stood in for; the dock passes History the preview's choice.
 */

const { deleteConversation } = vi.hoisted(() => ({
  deleteConversation: vi.fn(),
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  // History reads the preview list only for third-party history, which needs
  // a host scope this test does not give it.
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useDeleteConversationMutation: () => ({ mutateAsync: deleteConversation }),
  useRegenerateConversationTitleMutation: () => ({ mutateAsync: vi.fn() }),
  useRenameConversationMutation: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

const FORKED_AT = '2026-08-08T12:00:30.000Z';
const fork = (target: string, relation?: 'side-chat') => ({
  sourceConversationId: 'parent',
  targetConversationId: target,
  targetAgent: 'claude',
  forkedAt: FORKED_AT,
  ...(relation ? { relation } : {}),
});
const row = (
  id: string,
  title: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  source: 'runtime',
  agentSlug: 'claude',
  title,
  createdAt: '2026-08-08T12:00:00.000Z',
  updatedAt: '2026-08-08T12:01:00.000Z',
  messageCount: 2,
  mutable: true,
  ...extra,
});
/** The inventory as the server lists a parent, its side chat and its fork. */
const initialConversations = [
  row('parent', 'Parent chat', {
    forkProvenance: {
      forkedTo: [
        fork('side', 'side-chat'),
        // Closed before it was sent: the fact stays, the conversation is gone.
        fork('discarded', 'side-chat'),
        fork('fork'),
      ],
    },
  }),
  row('side', 'Side question', {
    forkProvenance: { forkedFrom: fork('side', 'side-chat'), forkedTo: [] },
  }),
  row('fork', 'Fork of Parent chat', {
    forkProvenance: { forkedFrom: fork('fork'), forkedTo: [] },
  }),
];

/** What the list reads: the delete test removes a conversation from it, as the
 *  server's inventory does once the real delete has gone through. */
let conversations = initialConversations;
beforeEach(() => {
  conversations = initialConversations;
  deleteConversation.mockReset();
});

vi.mock('../hooks/useSessionManagementViewModel', () => ({
  useSessionManagementViewModel: () => ({
    conversations,
    loading: false,
    hasMore: false,
    loadingMore: false,
    loadMoreError: false,
    loadMore: vi.fn(),
  }),
}));

const { ConversationHistory } = await import(
  '../components/chat/ConversationHistory'
);

afterEach(cleanup);

function renderHistory(
  sideChats: boolean,
  projectScope?: { slug: string; name: string },
) {
  const onOpenConversation = vi.fn();
  const history = () => (
    <ConversationHistory
      sessions={[]}
      activeSessionId={null}
      agents={[{ slug: 'claude', name: 'Claude' }]}
      projects={[]}
      sideChats={sideChats}
      projectScope={projectScope}
      onTitleUpdate={vi.fn()}
      onDelete={vi.fn()}
      onSelect={vi.fn()}
      onOpenConversation={onOpenConversation}
      onClose={vi.fn()}
    />
  );
  const { rerender } = render(history());
  return { onOpenConversation, rerender: () => rerender(history()) };
}
/** The parent's row apart from its Side chats list: its title and meta line,
 *  its ordinary forks, and its own actions. */
const parentRowSnapshot = () => {
  const item = screen
    .getByRole('button', { name: 'Open conversation Parent chat' })
    .closest('.session-item') as HTMLElement;
  const forks = within(item).queryByText('Forked to')?.parentElement;
  return {
    title: item.querySelector('.session-item__title-row')?.textContent,
    meta: item.querySelector('.session-item__meta')?.textContent,
    forks: forks?.textContent,
    actions: Array.from(
      item.querySelectorAll<HTMLButtonElement>(
        '.session-item__actions > button',
      ),
    ).map((button) => button.getAttribute('aria-label') ?? button.title),
  };
};
const rowTitles = () =>
  screen
    .getAllByRole('button', { name: /^Open conversation / })
    .map((element) => element.getAttribute('aria-label'));

describe('History with the Side chats preview on', () => {
  test('a side chat is not a row of its own; its parent lists it, and the link opens it', () => {
    const { onOpenConversation } = renderHistory(true);
    expect(rowTitles()).toEqual([
      'Open conversation Parent chat',
      'Open conversation Fork of Parent chat',
    ]);
    expect(screen.getByText('History · 2')).toBeTruthy();

    const sideChats = screen.getByText('Side chats').parentElement!;
    // Only the side chat that still exists: the discarded one left nothing.
    expect(sideChats.querySelectorAll('li')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Side question' }));
    expect(onOpenConversation).toHaveBeenCalledWith(
      initialConversations.find((conversation) => conversation.id === 'side'),
    );
    // The ordinary fork stays where forks are listed, and the side chat is
    // not repeated there.
    const forks = screen.getByText('Forked to').parentElement!;
    expect(forks.textContent).toContain('Fork of Parent chat');
    expect(forks.textContent).not.toContain('Side question');
  });
});

describe('Deleting a side chat from History (preview on)', () => {
  test('Delete on a nested side chat asks, deletes that chat once through the existing delete, and leaves the parent as it was', async () => {
    deleteConversation.mockImplementation(async () => {
      // The server's inventory after a real delete: the side chat is gone and
      // its parent's recorded fork fact stays.
      conversations = initialConversations.filter(({ id }) => id !== 'side');
    });
    const { rerender } = renderHistory(true);
    const parentBefore = parentRowSnapshot();
    const sideChats = screen.getByText('Side chats').parentElement!;

    // Reachable by keyboard: a native button, in tab order, named for the chat.
    const remove = within(sideChats).getByRole('button', {
      name: 'Delete Side question',
    });
    expect(remove.tabIndex).toBe(0);
    fireEvent.click(remove);

    // The same confirmation as any conversation's delete; nothing yet.
    expect(
      screen.getByText('Delete "Side question"? This cannot be undone.'),
    ).toBeTruthy();
    expect(deleteConversation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(deleteConversation).toHaveBeenCalledTimes(1));
    expect(deleteConversation).toHaveBeenCalledWith({
      agentSlug: 'claude',
      conversationId: 'side',
    });

    rerender();
    expect(screen.queryByText('Side chats')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Side question' })).toBeNull();
    expect(rowTitles()).toEqual([
      'Open conversation Parent chat',
      'Open conversation Fork of Parent chat',
    ]);
    // The parent keeps its own title, meta line, forks and actions; nothing
    // was asked of it and nothing else was deleted.
    expect(parentRowSnapshot()).toEqual(parentBefore);
    expect(deleteConversation).toHaveBeenCalledTimes(1);
  });

  test('Cancel in the confirmation deletes nothing and keeps the entry', () => {
    renderHistory(true);
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete Side question' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(deleteConversation).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Side question' })).toBeTruthy();
  });

  test('a side chat the person may not change lists no Delete, as any row does not', () => {
    conversations = initialConversations.map((conversation) =>
      conversation.id === 'side'
        ? { ...conversation, mutable: false }
        : conversation,
    );
    renderHistory(true);
    expect(screen.getByRole('button', { name: 'Side question' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Delete Side question' }),
    ).toBeNull();
  });

  test('Delete on the nested entry does not open the side chat', () => {
    const { onOpenConversation } = renderHistory(true);
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete Side question' }),
    );
    expect(onOpenConversation).not.toHaveBeenCalled();
  });
});

describe('side chats under a Project scope', () => {
  test('a side chat in another Project than the scope has no nested entry and no Delete, as its row would not be listed', () => {
    conversations = [
      row('parent', 'Parent chat', {
        projectSlug: 'alpha',
        forkProvenance: { forkedTo: [fork('side', 'side-chat')] },
      }),
      // An editable side chat that went to another Project.
      row('side', 'Elsewhere side chat', {
        projectSlug: 'beta',
        forkProvenance: { forkedFrom: fork('side', 'side-chat'), forkedTo: [] },
      }),
    ];
    renderHistory(true, { slug: 'alpha', name: 'Alpha' });
    // Its row is not in this scope, and neither is its entry or its Delete.
    expect(screen.queryByText('Elsewhere side chat')).toBeNull();
    expect(screen.queryByText('Side chats')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /^Delete Elsewhere side chat/ }),
    ).toBeNull();
  });

  test('a side chat in the scope, or one with no Project, is listed with its Open and Delete', () => {
    conversations = [
      row('parent', 'Parent chat', {
        projectSlug: 'alpha',
        forkProvenance: {
          forkedTo: [fork('side', 'side-chat'), fork('legacy', 'side-chat')],
        },
      }),
      row('side', 'Same Project', {
        projectSlug: 'alpha',
        forkProvenance: { forkedFrom: fork('side', 'side-chat'), forkedTo: [] },
      }),
      // Older history keeps its row under a scope, so it keeps its entry.
      row('legacy', 'No Project yet', {
        forkProvenance: {
          forkedFrom: fork('legacy', 'side-chat'),
          forkedTo: [],
        },
      }),
    ];
    const { onOpenConversation } = renderHistory(true, {
      slug: 'alpha',
      name: 'Alpha',
    });
    for (const title of ['Same Project', 'No Project yet'])
      expect(
        screen.getByRole('button', { name: `Delete ${title}` }),
      ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Same Project' }));
    expect(onOpenConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'side',
        agentSlug: 'claude',
        projectSlug: 'alpha',
        title: 'Same Project',
      }),
    );
  });
});

describe('Clear all with side chats folded under their chat', () => {
  /** What Clear all asks Station to delete, in order, for either preview state. */
  async function clearAll(sideChats: boolean) {
    renderHistory(sideChats);
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    // The count is the editable conversations, whether or not a side chat is
    // folded under its chat.
    expect(
      screen.getByText(
        'Delete all 3 editable conversations? History kept by an external engine stays available.',
      ),
    ).toBeTruthy();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Clear all',
      }),
    );
    await waitFor(() => expect(deleteConversation).toHaveBeenCalledTimes(3));
    return deleteConversation.mock.calls.map(
      ([target]) => (target as { conversationId: string }).conversationId,
    );
  }

  test('an unsent side chat folded under its chat is cleared with the rest, exactly as its row would be with the preview off', async () => {
    const withPreview = await clearAll(true);
    expect(withPreview.sort()).toEqual(['fork', 'parent', 'side']);
    cleanup();
    deleteConversation.mockReset();
    const withoutPreview = await clearAll(false);
    expect(withPreview).toEqual(withoutPreview.sort());
  });
});

describe('History with the Side chats preview off', () => {
  test('a marked fork is a row like any fork, and the parent lists it with its forks', () => {
    renderHistory(false);
    expect(rowTitles()).toEqual([
      'Open conversation Parent chat',
      'Open conversation Side question',
      'Open conversation Fork of Parent chat',
    ]);
    expect(screen.queryByText('Side chats')).toBeNull();
    const forks = screen.getByText('Forked to').parentElement!;
    expect(forks.querySelectorAll('li')).toHaveLength(3);
    expect(forks.textContent).toContain('Side question');
    expect(
      screen.getAllByRole('button', { name: 'Forked from Parent chat' }),
    ).toHaveLength(2);
  });

  test('nothing in History offers a Delete beyond the ones every row has: a marked fork is deleted from its own row, as on main', async () => {
    renderHistory(false);
    expect(
      screen.queryByRole('button', { name: /^Delete .*Side chat/ }),
    ).toBeNull();
    // Each of the three rows, and no extra Delete among the parent's forks.
    expect(screen.getAllByTitle('Delete')).toHaveLength(3);
    const sideRow = screen
      .getByRole('button', { name: 'Open conversation Side question' })
      .closest('.session-item') as HTMLElement;
    fireEvent.click(within(sideRow).getByTitle('Delete'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteConversation).toHaveBeenCalledTimes(1));
    expect(deleteConversation).toHaveBeenCalledWith({
      agentSlug: 'claude',
      conversationId: 'side',
    });
  });
});
