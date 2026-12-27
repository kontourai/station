/** @vitest-environment jsdom */
import type { Notification } from '@kontourai/station-contracts/notification';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
});

const joined = (category: string) =>
  ({
    id: 'c1000000-0000-4000-8000-000000000002',
    source: 'project-membership',
    category,
    title: 'Maya joined Atlas',
    body: 'With an invitation link you sent.',
    priority: 'normal',
    status: 'delivered',
    scheduledAt: null,
    deliveredAt: '2026-12-24T12:00:00.000Z',
    metadata: {
      projectSlug: 'atlas',
      envelope: {
        v: 1,
        source: { kind: 'system', subsystem: 'project-membership' },
        audience: {
          kind: 'principal',
          principalId: 'human:local:owner',
          projectId: 'project-atlas',
        },
        urgency: 'info',
        target: {
          kind: 'path',
          path: '/projects/atlas/settings?section=people',
        },
        interrupt: 'silent',
      },
    },
    createdAt: '2026-12-24T12:00:00.000Z',
    updatedAt: '2026-12-24T12:00:00.000Z',
  }) as Notification;

test('somebody who joined is listed for you and opens people and access', () => {
  feed.items = [joined('member-joined')];
  feed.read.mockResolvedValue(undefined);
  const open = vi
    .spyOn(navigationStore, 'navigate')
    .mockImplementation(() => {});
  render(<ForYou />);
  expect(screen.getByRole('region', { name: 'For you 1' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Maya joined Atlas/ }));
  expect(open).toHaveBeenCalledWith('/projects/atlas/settings?section=people');
  expect(feed.read).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'c1000000-0000-4000-8000-000000000002' }),
  );
});

test('another kind of record is not listed for you', () => {
  feed.items = [joined('something-else')];
  const { container } = render(<ForYou />);
  expect(container.innerHTML).toBe('');
});
