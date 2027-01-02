// @vitest-environment jsdom
import { parseConversationReferenceIds } from '@kontourai/station-contracts/conversation-reference';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { activeChatsStore } from '../../../contexts/active-chats-store';
import { ReviewChats } from '../ReviewChats';

const f = vi.hoisted(() => ({
  scope: {
    apiBase: 'https://station.example',
    authorityKey: 'owner',
    isCurrent: vi.fn(() => true),
  },
  list: vi.fn(),
  allowed: vi.fn(),
  read: vi.fn(),
  check: vi.fn(),
  change: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  listConversationReviewPage: f.list,
  canQuoteConversations: f.allowed,
  readConversation: f.read,
  reviewConversationWork: f.check,
  changeReviewedConversation: f.change,
}));
vi.mock('../../../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../../../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => f.scope,
}));
vi.mock('../useConversationWorkState', () => ({
  useConversationWorkState: () => ({
    canReview: true,
    settled: {},
    scopeKey: JSON.stringify([f.scope.apiBase, f.scope.authorityKey]),
    query: { refetch: f.refresh },
  }),
}));
const updatedAt = '2026-12-01T00:00:00Z';
beforeEach(() => {
  vi.clearAllMocks();
  f.allowed.mockResolvedValue(true);
  f.scope.isCurrent.mockReturnValue(true);
  activeChatsStore.initChat('here');
  activeChatsStore.updateChat('here', { input: 'My question' });
  f.list.mockResolvedValue({
    items: [
      { id: 'here', title: 'Current chat', updatedAt },
      { id: 'one', title: 'Release notes', projectSlug: 'station', updatedAt },
      { id: 'two', title: 'Follow up', updatedAt },
    ],
    hasMore: false,
  });
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <ReviewChats activeChatSessionId="here" onClose={vi.fn()} />
    </QueryClientProvider>,
  );
});
afterEach(() => {
  cleanup();
  activeChatsStore.removeChat('here');
  activeChatsStore.removeChat('one');
});
async function selectOne() {
  fireEvent.click(
    await screen.findByRole('checkbox', { name: /Release notes/ }),
  );
  expect(screen.queryByText('Current chat')).toBeNull();
}
function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }));
}
test('adds only the previewed text to the existing draft and neutralizes links to other chats', async () => {
  await selectOne();
  click('Preview text');
  expect(f.read).not.toHaveBeenCalled();
  f.read.mockResolvedValue({
    conversationId: 'one',
    messages: [
      {
        role: 'assistant',
        text: '[link](/?surface=chat&session=private) @Alice [old](/activity?session=secret)',
      },
      { role: 'system', text: 'internal' },
      { role: 'user', text: 'imported', importedFrom: 'elsewhere' },
    ],
  });
  click(/Choose excerpts/);
  fireEvent.click(await screen.findByRole('checkbox', { name: /Assistant/ }));
  expect(f.read).toHaveBeenCalledWith(
    f.scope.apiBase,
    'one',
    { from: 'end', limit: 6 },
    expect.objectContaining({ requestScope: f.scope }),
  );
  expect(activeChatsStore.getSnapshot().here.input).toBe('My question');
  const preview = screen.getByText(/From my chats/).textContent;
  click('Add to draft');
  await screen.findByText(/Added to your draft/);
  const draft = activeChatsStore.getSnapshot().here.input;
  expect(draft).toBe('My question\n\n' + preview);
  expect(draft).toContain('Assistant');
  expect(draft).not.toMatch(/@Alice|internal|imported/);
  expect(parseConversationReferenceIds(draft)).toEqual([]);
  expect(f.change).not.toHaveBeenCalled();
});
test('never overwrites a newer draft', async () => {
  await selectOne();
  click('Preview text');
  activeChatsStore.updateChat('here', { input: 'Newer text' });
  click('Add to draft');
  expect(activeChatsStore.getSnapshot().here.input).toBe('Newer text');
  expect(await screen.findByText(/draft changed/)).toBeTruthy();
});
test('checks before applying and undoes only confirmed changes', async () => {
  await selectOne();
  fireEvent.click(screen.getByRole('checkbox', { name: /Follow up/ }));
  click('Review cleanup');
  fireEvent.click(screen.getByRole('checkbox', { name: /Require a merged/ }));
  f.check.mockResolvedValue([
    { id: 'one', revision: 'a'.repeat(64), merged: 1, removed: 0 },
    { id: 'two', reason: 'An open question.' },
  ]);
  click('Check chats');
  expect(await screen.findByText(/Skipped.*open question/)).toBeTruthy();
  expect(f.change).not.toHaveBeenCalled();
  f.change.mockResolvedValue(updatedAt);
  click('Mark 1 done');
  expect(await screen.findByText('Marked done')).toBeTruthy();
  expect(f.change).toHaveBeenCalledWith(
    f.scope.apiBase,
    'one',
    {
      settled: true,
      revision: 'a'.repeat(64),
      review: {
        currentChat: 'here',
        requirePullRequest: true,
        requireWorktree: false,
      },
    },
    expect.objectContaining({ requestScope: f.scope }),
  );
  click('Undo');
  expect(await screen.findByText('Reopened')).toBeTruthy();
  expect(f.change).toHaveBeenLastCalledWith(
    f.scope.apiBase,
    'one',
    { settled: false, undoAt: updatedAt },
    expect.anything(),
  );
  expect(f.change).toHaveBeenCalledTimes(2);
  expect(f.read).not.toHaveBeenCalled();
});
test('a newly queued message after confirmation preview keeps the chat open', async () => {
  await selectOne();
  click('Review cleanup');
  f.check.mockResolvedValue([
    { id: 'one', revision: 'a'.repeat(64), merged: 0, removed: 0 },
  ]);
  click('Check chats');
  await screen.findByRole('button', { name: 'Mark 1 done' });
  activeChatsStore.initChat('one');
  activeChatsStore.updateChat('one', { queuedMessages: ['continue'] });
  click('Mark 1 done');
  expect(await screen.findByText(/Left open/)).toBeTruthy();
  expect(f.change).not.toHaveBeenCalled();
});

test('a changed destination stops the read before any excerpt is loaded', async () => {
  await selectOne();
  click('Preview text');
  f.allowed.mockResolvedValue(false);
  click(/Choose excerpts/);
  expect(await screen.findByText(/Choose private chats/)).toBeTruthy();
  expect(f.read).not.toHaveBeenCalled();
  expect(activeChatsStore.getSnapshot().here.input).toBe('My question');
});
