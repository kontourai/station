/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

/**
 * Side chats in History (the `side-chats` Feature Preview), with the real
 * History list and the real conversation row. Only the data reads are stood
 * in for: the preview catalog and the inventory the list is built from.
 */
const preview = vi.hoisted(() => ({ enabled: false }));

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'side-chats', label: 'Side chats', enabled: preview.enabled }],
  }),
  useDeleteConversationMutation: () => ({ mutateAsync: vi.fn() }),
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
  mutable: false,
  ...extra,
});
/** The inventory as the server lists a parent, its side chat and its fork. */
const conversations = [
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
  row('side', 'Side chat: Parent chat', {
    forkProvenance: { forkedFrom: fork('side', 'side-chat'), forkedTo: [] },
  }),
  row('fork', 'Fork of Parent chat', {
    forkProvenance: { forkedFrom: fork('fork'), forkedTo: [] },
  }),
];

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

afterEach(() => {
  cleanup();
  preview.enabled = false;
});

function renderHistory() {
  const onOpenConversation = vi.fn();
  render(
    <ConversationHistory
      sessions={[]}
      activeSessionId={null}
      agents={[{ slug: 'claude', name: 'Claude' }]}
      projects={[]}
      onTitleUpdate={vi.fn()}
      onDelete={vi.fn()}
      onSelect={vi.fn()}
      onOpenConversation={onOpenConversation}
      onClose={vi.fn()}
    />,
  );
  return { onOpenConversation };
}
const rowTitles = () =>
  screen
    .getAllByRole('button', { name: /^Open conversation / })
    .map((element) => element.getAttribute('aria-label'));

describe('History with the Side chats preview on', () => {
  test('a side chat is not a row of its own; its parent lists it, and the link opens it', () => {
    preview.enabled = true;
    const { onOpenConversation } = renderHistory();
    expect(rowTitles()).toEqual([
      'Open conversation Parent chat',
      'Open conversation Fork of Parent chat',
    ]);
    expect(screen.getByText('History · 2')).toBeTruthy();

    const sideChats = screen.getByText('Side chats').parentElement!;
    // Only the side chat that still exists: the discarded one left nothing.
    expect(sideChats.querySelectorAll('li')).toHaveLength(1);
    fireEvent.click(
      screen.getByRole('button', { name: 'Side chat: Parent chat' }),
    );
    expect(onOpenConversation).toHaveBeenCalledWith(
      'side',
      'claude',
      undefined,
      undefined,
      undefined,
    );
    // The ordinary fork stays where forks are listed, and the side chat is
    // not repeated there.
    const forks = screen.getByText('Forked to').parentElement!;
    expect(forks.textContent).toContain('Fork of Parent chat');
    expect(forks.textContent).not.toContain('Side chat: Parent chat');
  });
});

describe('History with the Side chats preview off', () => {
  test('a marked fork is a row like any fork, and the parent lists it with its forks', () => {
    renderHistory();
    expect(rowTitles()).toEqual([
      'Open conversation Parent chat',
      'Open conversation Side chat: Parent chat',
      'Open conversation Fork of Parent chat',
    ]);
    expect(screen.queryByText('Side chats')).toBeNull();
    const forks = screen.getByText('Forked to').parentElement!;
    expect(forks.querySelectorAll('li')).toHaveLength(3);
    expect(forks.textContent).toContain('Side chat: Parent chat');
    expect(
      screen.getAllByRole('button', { name: 'Forked from Parent chat' }),
    ).toHaveLength(2);
  });
});
