// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { type ComponentProps, createRef, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { MentionAutocomplete } from '../MentionAutocomplete';

const mentionQuery = vi.hoisted(() => ({
  result: {
    data: {
      // Host-ranked and flat, as `/files/search` answers (#6603).
      entries: [
        { name: 'src', path: 'src', type: 'directory' as const },
        { name: 'other.ts', path: 'src/other.ts', type: 'file' as const },
        {
          name: 'ChatInputArea.tsx',
          path: 'src/ChatInputArea.tsx',
          type: 'file' as const,
        },
      ],
      partial: false,
    },
    isLoading: false,
    isError: false,
    isPlaceholderData: false,
  },
}));

const chatReads = vi.hoisted(() => ({
  inventory: vi.fn(),
  search: vi.fn(),
}));

vi.mock('@kontourai/station-sdk/coding-file-mentions-query', () => ({
  useCodingFileMentionCandidatesQuery: () => mentionQuery.result,
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchConversationInventory: chatReads.inventory,
}));

vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  searchConversationMessages: chatReads.search,
}));

const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'owner',
  isCurrent: () => true,
};
const files = {
  location: { projectSlug: 'station', workingDir: '/repo/station' },
  requestScope: scope,
};
const eligible = { eligible: true, visibility: 'personal-private' } as const;
const hostedRefusal = {
  eligible: false,
  reason: 'destination-visibility-unavailable',
} as const;

type Controller = (key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean;

function renderMenu(
  props: Partial<ComponentProps<typeof MentionAutocomplete>> = {},
) {
  const keyboardController = createRef<Controller | null>();
  const onSelectFile = vi.fn();
  const onSelectChat = vi.fn();
  const onActiveDescendantChange = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrap = (node: ReactNode) => (
    <QueryClientProvider client={client}>{node}</QueryClientProvider>
  );
  const element = (
    overrides: Partial<ComponentProps<typeof MentionAutocomplete>> = {},
  ) => (
    <MentionAutocomplete
      files={files}
      chats={null}
      query="src"
      listboxId="mention"
      keyboardController={keyboardController}
      onActiveDescendantChange={onActiveDescendantChange}
      onSelectFile={onSelectFile}
      onSelectChat={onSelectChat}
      {...props}
      {...overrides}
    />
  );
  const view = render(wrap(element()));
  return {
    keyboardController,
    onSelectFile,
    onSelectChat,
    onActiveDescendantChange,
    rerender: (
      overrides: Partial<ComponentProps<typeof MentionAutocomplete>> = {},
    ) => view.rerender(wrap(element(overrides))),
  };
}

const chats = (blockReason: (id: string) => string | null = () => null) => ({
  scope,
  activeConversationId: 'current',
  blockReason,
});

beforeEach(() => {
  chatReads.inventory.mockReset();
  chatReads.search.mockReset();
  chatReads.search.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('MentionAutocomplete files', () => {
  test('filters the bounded project tree and supports pointer selection', () => {
    const { onSelectFile } = renderMenu({ query: 'chatinput' });

    expect(
      screen.getByRole('listbox', { name: 'Files and folders' }),
    ).toBeTruthy();
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.click(screen.getByRole('option', { name: /ChatInputArea\.tsx/ }));
    expect(onSelectFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'src/ChatInputArea.tsx', type: 'file' }),
    );
  });

  test('moves through results by keyboard and selects the active row', () => {
    const { keyboardController, onSelectFile } = renderMenu();

    keyboardController.current?.('ArrowDown');
    keyboardController.current?.('Enter');
    expect(onSelectFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'src/other.ts' }),
    );
  });

  test('describes every bounded partial result without inventing a scan count', () => {
    const ready = mentionQuery.result;
    mentionQuery.result = {
      ...ready,
      data: { ...ready.data, partial: true },
    };
    renderMenu();

    expect(
      screen.getByText('Results are incomplete; refine the path'),
    ).toBeTruthy();
    expect(screen.queryByText(/5,000/)).toBeNull();
    mentionQuery.result = ready;
  });

  test('retains keyboard navigation while matching suggestions are loading', () => {
    const ready = mentionQuery.result;
    mentionQuery.result = {
      data: undefined,
      isLoading: true,
      isError: false,
    } as unknown as typeof ready;
    const {
      keyboardController,
      onSelectFile,
      onActiveDescendantChange,
      rerender,
    } = renderMenu();
    expect(onActiveDescendantChange).toHaveBeenLastCalledWith(undefined);
    keyboardController.current?.('ArrowDown');
    mentionQuery.result = ready;
    rerender();
    expect(screen.getAllByRole('option')[1].getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(onActiveDescendantChange).toHaveBeenLastCalledWith(
      'mention-option-1',
    );
    keyboardController.current?.('Enter');
    expect(onSelectFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'src/other.ts' }),
    );
  });
});

describe('MentionAutocomplete file ordering', () => {
  test('keeps the host order and shows its subsequence matches', () => {
    renderMenu({ query: 'cia' });
    // `cia` is no substring of the path; the host still ranks it.
    expect(
      screen.getAllByRole('option').map((option) => option.textContent),
    ).toEqual(['·src/ChatInputArea.tsx']);
  });

  test('keeps the previous results visible while the next query settles', () => {
    vi.useFakeTimers();
    const { rerender } = renderMenu({ query: 'src' });
    expect(screen.getAllByRole('option')).toHaveLength(3);
    rerender({ query: 'src/o' });
    // Debounce pending: the held answer narrows instead of emptying.
    expect(
      screen.getAllByRole('option').map((option) => option.textContent),
    ).toEqual(['·src/other.ts']);
    expect(screen.getByText('Finding files…')).toBeTruthy();
    expect(screen.queryByText('Nothing found')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(screen.queryByText('Finding files…')).toBeNull();
  });

  test('marks a held answer as updating while the lookup runs', () => {
    const ready = mentionQuery.result;
    mentionQuery.result = { ...ready, isPlaceholderData: true };
    try {
      renderMenu({ query: 'src' });
      expect(screen.getAllByRole('option')).toHaveLength(3);
      expect(screen.getByText('Finding files…')).toBeTruthy();
      expect(screen.queryByText('Nothing found')).toBeNull();
      expect(
        screen.queryByText('Results are incomplete; refine the path'),
      ).toBeNull();
    } finally {
      mentionQuery.result = ready;
    }
  });
});

describe('MentionAutocomplete chats (#6606)', () => {
  test('groups Files and Chats in one listbox and keyboard moves across both', async () => {
    chatReads.inventory.mockResolvedValue({
      items: [
        {
          id: 'c-1',
          title: 'Release src checklist',
          projectSlug: 'station',
          updatedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
          referenceEligibility: eligible,
        },
      ],
      hasMore: false,
    });
    const { keyboardController, onSelectChat } = renderMenu({
      chats: chats(),
    });

    const listbox = await screen.findByRole('listbox', {
      name: 'Mention a file or chat',
    });
    const chatGroup = await within(listbox).findByRole('group', {
      name: 'Chats',
    });
    const fileGroup = within(listbox).getByRole('group', { name: 'Files' });
    expect(within(fileGroup).getAllByRole('option')).toHaveLength(3);
    const chat = within(chatGroup).getByRole('option', {
      name: /Release src checklist/,
    });
    // Project and recency are visible text on the row.
    expect(chat.textContent).toContain('station · 2h ago');
    // The inventory read is the one the server serves for the whole window.
    expect(chatReads.inventory).toHaveBeenCalledWith(
      'http://station.test',
      expect.objectContaining({ limit: 100, requestScope: scope }),
    );

    act(() => {
      for (let step = 0; step < 3; step += 1)
        keyboardController.current?.('ArrowDown');
    });
    expect(chat.getAttribute('aria-selected')).toBe('true');
    keyboardController.current?.('Enter');
    expect(onSelectChat).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c-1', projectSlug: 'station' }),
    );
  });

  test('works without a project folder: Chats alone, ranked by the shared rule', async () => {
    chatReads.inventory.mockResolvedValue({
      items: [
        {
          id: 'c-old',
          title: 'Notes about deploys',
          referenceEligibility: eligible,
        },
        { id: 'c-new', title: 'Deploy plan', referenceEligibility: eligible },
        { id: 'current', title: 'Deploy now', referenceEligibility: eligible },
      ],
      hasMore: false,
    });
    renderMenu({ files: null, chats: chats(), query: 'deploy' });

    const listbox = await screen.findByRole('listbox', { name: 'Chats' });
    await waitFor(() =>
      expect(within(listbox).getAllByRole('option')).toHaveLength(2),
    );
    // A prefix match ranks above a later word match, whatever the
    // inventory order, and the open chat is not offered.
    expect(
      within(listbox)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      expect.stringContaining('Deploy plan'),
      expect.stringContaining('Notes about deploys'),
    ]);
    expect(screen.queryByText('Files')).toBeNull();
  });

  test('adds chats the server message search found, below title matches', async () => {
    chatReads.inventory.mockResolvedValue({
      items: [
        { id: 'c-1', title: 'Kickoff', referenceEligibility: eligible },
        { id: 'c-2', title: 'Rollout', referenceEligibility: eligible },
        { id: 'peer', title: 'Elsewhere', referenceEligibility: eligible },
      ],
      hasMore: false,
    });
    chatReads.search.mockResolvedValue([
      {
        conversationId: 'c-1',
        messageId: 'm-1',
        role: 'user',
        excerpt: '…the rollout window is Friday…',
      },
      {
        conversationId: 'peer',
        messageId: 'm-2',
        role: 'user',
        excerpt: 'rollout on another Station',
        sourceInstanceId: 'peer-station',
      },
    ]);
    renderMenu({ files: null, chats: chats(), query: 'rollout' });

    const listbox = await screen.findByRole('listbox', { name: 'Chats' });
    await waitFor(() =>
      expect(within(listbox).getAllByRole('option')).toHaveLength(2),
    );
    const [first, second] = within(listbox).getAllByRole('option');
    expect(first.textContent).toContain('Rollout');
    expect(second.textContent).toContain('Kickoff');
    expect(second.textContent).toContain('the rollout window is Friday');
    expect(chatReads.search).toHaveBeenCalledWith(
      'http://station.test',
      'rollout',
      expect.objectContaining({ requestScope: scope }),
    );
  });

  test('a chat that cannot be added stays listed, disabled, with its reason as text', async () => {
    chatReads.inventory.mockResolvedValue({
      items: [
        { id: 'c-1', title: 'Already in', referenceEligibility: eligible },
        { id: 'c-2', title: 'Free', referenceEligibility: eligible },
      ],
      hasMore: false,
    });
    const { keyboardController, onSelectChat } = renderMenu({
      files: null,
      chats: chats((id) =>
        id === 'c-1' ? 'This conversation is already referenced.' : null,
      ),
      query: '',
    });

    const blocked = await screen.findByRole('option', { name: /Already in/ });
    expect(blocked.getAttribute('aria-disabled')).toBe('true');
    expect(blocked.textContent).toContain(
      'This conversation is already referenced.',
    );
    fireEvent.click(blocked);
    expect(onSelectChat).not.toHaveBeenCalled();
    // The highlight skips it: Enter chooses the first row that can be chosen.
    expect(
      screen
        .getByRole('option', { name: /Free/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
    keyboardController.current?.('Enter');
    expect(onSelectChat).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c-2' }),
    );
  });

  test('hides the Chats group where the Station marks every chat ineligible (hosted)', async () => {
    chatReads.inventory.mockResolvedValue({
      items: [
        {
          id: 'c-1',
          title: 'Tenant chat',
          referenceEligibility: hostedRefusal,
        },
      ],
      hasMore: false,
    });
    renderMenu({ chats: chats(), query: '' });

    await waitFor(() => expect(chatReads.inventory).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByText('Finding chats…')).toBeNull(),
    );
    expect(screen.queryByRole('group', { name: 'Chats' })).toBeNull();
    expect(screen.queryByText('Tenant chat')).toBeNull();
    expect(
      screen.getByRole('listbox', { name: 'Files and folders' }),
    ).toBeTruthy();
    // It never searches messages it could not offer.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(chatReads.search).not.toHaveBeenCalled();
  });

  test('without a project folder on a hosted Station the menu renders nothing', async () => {
    chatReads.inventory.mockResolvedValue({
      items: [
        {
          id: 'c-1',
          title: 'Tenant chat',
          referenceEligibility: hostedRefusal,
        },
      ],
      hasMore: false,
    });
    const { keyboardController } = renderMenu({
      files: null,
      chats: chats(),
      query: '',
    });

    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(keyboardController.current?.('ArrowDown')).toBe(false);
  });

  test('says when no chat matches in a full inventory window', async () => {
    chatReads.inventory.mockResolvedValue({
      items: [{ id: 'c-1', title: 'Kickoff', referenceEligibility: eligible }],
      hasMore: true,
    });
    renderMenu({ files: null, chats: chats(), query: 'zz' });

    expect(
      await screen.findByText('No match in the 100 most recent chats'),
    ).toBeTruthy();
  });

  test('a failed inventory read says so instead of an empty list', async () => {
    chatReads.inventory.mockRejectedValue(new Error('offline'));
    renderMenu({ files: null, chats: chats(), query: '' });

    expect(await screen.findByText('Chats unavailable')).toBeTruthy();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });
});
