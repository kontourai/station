/** @vitest-environment jsdom */
import type { Notification } from '@kontourai/station-contracts/notification';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { navigationStore } from '../../../contexts/navigation-store';
import { ForYou } from '../InboxExtras';

const feed = vi.hoisted(() => ({ items: [] as unknown[], read: vi.fn() }));
vi.mock('../../../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../../../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: '',
    authorityKey: 'owner',
    isCurrent: () => true,
  }),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  usePersonNotificationsQuery: () => ({ data: feed.items, isSuccess: true }),
  useMarkPersonNotificationReadMutation: () => ({ mutateAsync: feed.read }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  feed.read.mockReset();
});

const people = '/projects/atlas/settings?section=people';
const message =
  '/projects/atlas?section=room&message=a1000000-0000-4000-8000-000000000009';

const record = (
  category: string,
  title: string,
  path: string,
  readAt?: string,
) =>
  ({
    id: 'c1000000-0000-4000-8000-000000000002',
    source: 'project',
    category,
    title,
    body: 'What it says.',
    priority: 'normal',
    status: 'delivered',
    scheduledAt: null,
    deliveredAt: '2026-12-24T12:00:00.000Z',
    metadata: {
      projectSlug: 'atlas',
      envelope: {
        v: 1,
        source: { kind: 'system', subsystem: 'project' },
        audience: {
          kind: 'principal',
          principalId: 'human:local:owner',
          projectId: 'project-atlas',
        },
        urgency: 'info',
        target: { kind: 'path', path },
        interrupt: 'silent',
        ...(readAt && { readAt, readBy: 'device:phone' }),
      },
    },
    createdAt: '2026-12-24T12:00:00.000Z',
    updatedAt: '2026-12-24T12:00:00.000Z',
  }) as Notification;

test.each([
  { category: 'member-joined', title: 'Maya joined Atlas', path: people },
  {
    category: 'room-mention',
    title: 'Lin mentioned you in #general',
    path: message,
  },
])(
  '$category is listed for you, and the keyboard opens it and marks it read',
  async ({ category, title, path }) => {
    feed.items = [record(category, title, path)];
    feed.read.mockResolvedValue(undefined);
    const open = vi
      .spyOn(navigationStore, 'navigate')
      .mockImplementation(() => {});
    render(<ForYou />);
    expect(screen.getByRole('region', { name: 'For you 1' })).toBeTruthy();
    expect(screen.getByText('What it says.')).toBeTruthy();
    screen.getByRole('button', { name: new RegExp(`New: ${title}`) }).focus();
    expect(feed.read).not.toHaveBeenCalled();
    await userEvent.keyboard('{Enter}');
    expect(open).toHaveBeenCalledWith(path);
    expect(feed.read).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1000000-0000-4000-8000-000000000002' }),
    );
  },
);

test('one that was read stays listed and is no longer called new', () => {
  feed.items = [
    record(
      'member-joined',
      'Maya joined Atlas',
      people,
      '2026-12-24T13:00:00.000Z',
    ),
  ];
  render(<ForYou />);
  expect(screen.getByText('Maya joined Atlas')).toBeTruthy();
  expect(screen.queryByText(/New:/)).toBeNull();
});

test('another kind of record is not listed for you', () => {
  feed.items = [record('something-else', 'Something else', people)];
  const { container } = render(<ForYou />);
  expect(container.innerHTML).toBe('');
});
