/** @vitest-environment jsdom */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openChatsStore } from '../../../contexts/open-chats-store';
import type { HomeWorkItem } from '../../../views/home/home-view-model';

const search = vi.hoisted(() => vi.fn());
const member = vi.hoisted(() => ({ is: false }));
vi.mock('../../../hooks/useStationPolicyReadOnly', async (original) => ({
  ...(await original<
    typeof import('../../../hooks/useStationPolicyReadOnly')
  >()),
  useIsStationMember: () => member.is,
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useMessageSearchQuery: search,
}));

const { savedFileChatId } = await import('../savedFileChats');
const { ChatListSearchMore, useChatListSearchMore } = await import(
  '../ChatListSearchMore'
);

const item = (id: string, title: string) =>
  ({
    id,
    conversationId: id,
    title,
    agentSlug: 'writer',
    agentLabel: 'Writer',
    projectLabel: 'Atlas',
  }) as HomeWorkItem;
const shown = item('shown', 'Trim the bundle');
const named = item('named', 'Coupon totals');
const hidden = item('hidden', 'Coupon emails');
const match = (conversationId: string, extra = {}) => ({
  conversationId,
  messageId: `${conversationId}-message`,
  role: 'assistant',
  excerpt: `about a coupon in ${conversationId}`,
  ...extra,
});

function mount(query: string, onShowAll = vi.fn(), older: HomeWorkItem[] = []) {
  const scope = {
    items: [shown, named],
    effectiveValue: 'project:atlas',
  } as never;
  const all = [shown, named, hidden, ...older];
  function Probe({ text }: { text: string }) {
    const more = useChatListSearchMore(text, all, scope);
    return <ChatListSearchMore more={more} inProject onShowAll={onShowAll} />;
  }
  const { rerender } = render(<Probe text={query} />);
  return { onShowAll, type: (text: string) => rerender(<Probe text={text} />) };
}

beforeEach(() => {
  vi.useFakeTimers();
  search.mockReset();
  search.mockReturnValue({ data: { matches: [] }, isError: false });
});

/** Past the pause after typing. */
const typed = () => act(() => vi.advanceTimersByTime(300));

afterEach(() => {
  member.is = false;
  vi.useRealTimers();
});

test('says it is still searching until the server has answered', () => {
  search.mockReturnValue({ data: undefined, isFetching: true, isError: false });
  mount('coupon');
  expect(screen.getByRole('status').textContent).toBe(
    'Searching inside messages…',
  );
  search.mockReturnValue({ data: { matches: [] }, isFetching: false });
  typed();
  expect(screen.getByRole('status').textContent).toBe('');
});

test('lists a chat found only by its words, once, and opens it at the message', () => {
  const focus = vi
    .spyOn(openChatsStore, 'focus')
    .mockReturnValue(undefined as never);
  search.mockReturnValue({
    // The index need not say the agent; the chat's own row does.
    data: { matches: [match('shown'), match('shown'), match('named')] },
    isError: false,
  });
  mount('coupon');
  const rows = screen.getAllByRole('button', { name: /about a coupon/ });
  expect(rows.map((row) => row.textContent)).toEqual([
    'Trim the bundleabout a coupon in shown',
  ]);
  fireEvent.click(rows[0]!);
  expect(focus).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: 'shown',
      agentSlug: 'writer',
      messageId: 'shown-message',
    }),
  );
});

test('while somebody types on, only what also has the new text stays', () => {
  search.mockReturnValue({
    data: {
      matches: [
        match('shown', { excerpt: 'a coupon for March' }),
        match('other', { excerpt: 'a coupon', agentSlug: 'writer' }),
      ],
    },
    isError: false,
  });
  const { type } = mount('coupon');
  typed();
  type('coupon for');
  expect(
    screen
      .getAllByRole('button', { name: /a coupon/ })
      .map((row) => row.textContent),
  ).toEqual(['Trim the bundlea coupon for March']);
  expect(screen.getByRole('status').textContent).toBe(
    'Searching inside messages…',
  );
});

test('a chat whose row is not loaded is named by its agent', () => {
  search.mockReturnValue({
    data: { matches: [match('far', { agentSlug: 'writer' })] },
    isError: false,
  });
  const all = { items: [], effectiveValue: 'all' } as never;
  function Probe({ known }: { known: boolean }) {
    const more = useChatListSearchMore(
      'coupon',
      [],
      all,
      undefined,
      known ? [{ slug: 'writer', name: 'Release writer' }] : [],
    );
    return <ChatListSearchMore more={more} inProject onShowAll={vi.fn()} />;
  }
  const { rerender } = render(<Probe known />);
  expect(screen.getByText('Chat with Release writer')).toBeTruthy();
  rerender(<Probe known={false} />);
  expect(screen.getByText('Chat with writer')).toBeTruthy();
});

test('a failed search tries again by itself, less often each time, and at once when the connection is back', () => {
  const refetch = vi.fn();
  const failing = (errorUpdateCount: number) =>
    search.mockReturnValue({
      data: undefined,
      isError: true,
      error: new Error('The Station did not answer'),
      errorUpdateCount,
      errorUpdatedAt: errorUpdateCount,
      refetch,
    });
  failing(1);
  const { type } = mount('coupon');
  act(() => vi.advanceTimersByTime(5_000));
  expect(refetch).toHaveBeenCalledTimes(1);
  // Failed again: the next one waits longer.
  failing(2);
  type('coupon');
  act(() => vi.advanceTimersByTime(5_000));
  expect(refetch).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(5_000));
  expect(refetch).toHaveBeenCalledTimes(2);
  act(() => void window.dispatchEvent(new Event('online')));
  expect(refetch).toHaveBeenCalledTimes(3);
});

test('a search Station refused is not asked again by itself, and keeps Retry', () => {
  const refetch = vi.fn();
  search.mockReturnValue({
    data: undefined,
    isError: true,
    error: Object.assign(new Error('Not allowed'), { status: 403 }),
    errorUpdateCount: 1,
    errorUpdatedAt: 1,
    refetch,
  });
  mount('coupon');
  act(() => vi.advanceTimersByTime(120_000));
  expect(refetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(refetch).toHaveBeenCalledOnce();
});

test('says how many the filter hides, and shows them on request', () => {
  search.mockReturnValue({
    data: { matches: [match('hidden')] },
    isError: false,
  });
  const { onShowAll } = mount('coupon');
  // Found by its name and by its words: still one chat.
  fireEvent.click(
    screen.getByRole('button', { name: '1 more in other Projects · Show' }),
  );
  expect(onShowAll).toHaveBeenCalledOnce();
});

test('a failed search says so with Retry, and an empty field asks for nothing', () => {
  search.mockReturnValue({ data: undefined, isError: true, refetch: vi.fn() });
  mount('coupon');
  typed();
  expect(screen.getByRole('status').textContent).toContain(
    "Couldn't search inside messages.",
  );
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  search.mockClear();
  mount('');
  expect(search.mock.calls.at(-1)?.[1]).toMatchObject({ enabled: false });
});

test('says that older chats are searched by name only, while there are any', () => {
  const file = {
    ...item('old', 'Old chat'),
    id: savedFileChatId({ agentSlug: 'writer', id: 'old' } as never),
  };
  mount('coupon', vi.fn(), [file]);
  typed();
  expect(
    screen.getByText('Older chats are searched by name only.'),
  ).toBeTruthy();
});

test("a member's search asks for no messages and says that it goes by name", () => {
  member.is = true;
  search.mockReturnValue({
    data: undefined,
    isFetching: false,
    isError: false,
  });
  mount('coupon');
  // Not even while they type: nothing inside messages is searched for them.
  expect(screen.queryByText('Searching inside messages…')).toBeNull();
  typed();
  for (const [, options] of search.mock.calls)
    expect(options).toMatchObject({ enabled: false });
  expect(screen.getByText('Chats are searched by name only.')).toBeTruthy();
});
