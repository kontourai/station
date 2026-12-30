/** @vitest-environment jsdom */
import type { Notification } from '@kontourai/station-contracts/notification';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ForYouDot } from '../../../../components/header/ForYouDot';
import { ForYouRows } from '../ForYouRows';

const feed = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('../../../../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../../../../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: 'lin',
    isCurrent: () => true,
  }),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  usePersonNotificationsQuery: () => ({ data: feed.items, isSuccess: true }),
  useMarkPersonNotificationReadMutation: () => ({ mutateAsync: vi.fn() }),
}));
let inView: () => void = () => {};
vi.stubGlobal(
  'IntersectionObserver',
  class {
    constructor(tell: (entries: { isIntersecting: boolean }[]) => void) {
      inView = () => tell([{ isIntersecting: true }]);
    }
    observe() {}
    disconnect() {}
  },
);

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const at = '2026-12-28T10:00:00.000Z';
const item = (category: string, title: string) =>
  ({
    id: category,
    source: 'project',
    category,
    title,
    body: 'What it says.',
    priority: 'normal',
    status: 'delivered',
    scheduledAt: null,
    deliveredAt: at,
    createdAt: at,
    updatedAt: at,
    metadata: {
      projectSlug: 'atlas',
      envelope: {
        v: 1,
        source: { kind: 'system', subsystem: 'project' },
        audience: {
          kind: 'principal',
          principalId: 'human:account:lin',
          projectId: 'p',
        },
        urgency: 'attention',
        target: { kind: 'path', path: '/projects/atlas?section=room' },
        interrupt: 'default',
      },
    },
  }) satisfies Notification;
const nameOf = (slug: unknown) => (slug === 'atlas' ? 'Atlas' : undefined);

test('only a mention has an "@", and each leads to its place', () => {
  const offer = item('agent-offer', 'Maya asked you to maintain Writer');
  const onOpen = vi.fn();
  render(
    <ForYouRows
      rows={[item('room-mention', 'Maya mentioned you'), offer]}
      nameOf={nameOf}
      onOpen={onOpen}
    />,
  );
  const [mention, asked] = screen
    .getAllByRole('listitem')
    .map(({ textContent }) => textContent);
  expect(mention).toMatch(/^@Maya mentioned you/);
  expect(asked).toMatch(/^Maya asked you to maintain Writer/);
  expect(asked).toContain('Atlas');
  fireEvent.click(screen.getByRole('button', { name: `Open: ${offer.title}` }));
  expect(onOpen).toHaveBeenCalledWith(offer);
});

test("the bell's dot goes once Home has shown what is new", () => {
  const rows = [item('agent-offer', 'Maya asked you to maintain Writer')];
  feed.items = rows;
  render(
    <>
      <ForYouDot id="dot" />
      <ForYouRows rows={rows} nameOf={nameOf} onOpen={vi.fn()} />
    </>,
  );
  expect(screen.getByText('New for you')).toBeTruthy();
  act(() => inView());
  expect(screen.queryByText('New for you')).toBeNull();
});
