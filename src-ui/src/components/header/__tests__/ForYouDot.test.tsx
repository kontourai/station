/** @vitest-environment jsdom */
import type { Notification } from '@kontourai/station-contracts/notification';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useForYouSeen } from '../../notifications/for-you-seen';
import { ForYouDot } from '../ForYouDot';

const feed = vi.hoisted(() => ({ items: [] as unknown[], person: 'owner' }));
vi.mock('../../../contexts/ApiBaseContext', async (original) => ({
  ...(await original<typeof import('../../../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: feed.person,
    isCurrent: () => true,
  }),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  usePersonNotificationsQuery: () => ({ data: feed.items, isSuccess: true }),
  useMarkPersonNotificationReadMutation: () => ({ mutateAsync: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  feed.person = 'owner';
});

let minute = 0;
const mention = (readAt?: string) => {
  minute += 1;
  const at = new Date(Date.UTC(2026, 11, 24, 12, minute)).toISOString();
  return {
    id: `c1000000-0000-4000-8000-0000000000${10 + minute}`,
    source: 'project',
    category: 'room-mention',
    title: 'Lin mentioned you',
    status: 'delivered',
    priority: 'normal',
    createdAt: at,
    updatedAt: at,
    metadata: {
      envelope: {
        v: 1,
        source: { kind: 'system', subsystem: 'project' },
        audience: {
          kind: 'principal',
          principalId: 'human:local:owner',
          projectId: 'p',
        },
        urgency: 'attention',
        target: { kind: 'path', path: '/projects/atlas?section=room' },
        interrupt: 'default',
        ...(readAt && { readAt, readBy: 'device:phone' }),
      },
    },
  } as unknown as Notification;
};
/** The browser's own word for what is in view; here the test says it. */
let inView: ((visible: boolean) => void) | undefined;
vi.stubGlobal(
  'IntersectionObserver',
  class {
    constructor(tell: (entries: { isIntersecting: boolean }[]) => void) {
      inView = (isIntersecting) => tell([{ isIntersecting }]);
    }
    observe() {}
    disconnect() {
      inView = undefined;
    }
  },
);
function List({
  items,
  loading,
}: {
  items: Notification[];
  loading?: boolean;
}) {
  const list = useForYouSeen(items);
  if (loading) return null;
  return (
    <ul ref={list}>
      <li>first</li>
    </ul>
  );
}
const dot = () => screen.queryByText('New for you');

test('the bell has a quiet dot until a list has shown what others sent, and again for the next one', () => {
  const first = mention();
  feed.items = [first];
  const bell = (items?: Notification[]) => (
    <>
      <ForYouDot id="dot" />
      {items && <List items={items} />}
    </>
  );
  const view = render(bell());
  expect(dot()).toBeTruthy();
  act(() => view.rerender(bell([first])));
  // Below everything that needs the person it was not seen yet.
  act(() => inView?.(false));
  expect(dot()).toBeTruthy();
  act(() => inView?.(true));
  expect(dot()).toBeNull();
  act(() => view.rerender(bell()));
  expect(dot()).toBeNull();
  feed.items = [mention(), first];
  act(() => view.rerender(bell()));
  expect(dot()).toBeTruthy();
});

test('one that was opened on another device leaves no dot', () => {
  feed.items = [mention('2026-12-25T12:00:00.000Z')];
  render(<ForYouDot id="dot" />);
  expect(dot()).toBeNull();
});

test('what one person has seen stays new for another on the same device', () => {
  const sent = mention();
  feed.items = [sent];
  render(<List items={[sent]} />);
  act(() => inView?.(true));
  feed.person = 'maya';
  render(<ForYouDot id="dot" />);
  expect(dot()).toBeTruthy();
});

test('a list that is drawn only once the rest has loaded takes the dot away too', () => {
  const sent = mention();
  feed.items = [sent];
  const both = (loading: boolean) => (
    <>
      <ForYouDot id="dot" />
      <List items={[sent]} loading={loading} />
    </>
  );
  const view = render(both(true));
  expect(dot()).toBeTruthy();
  act(() => view.rerender(both(false)));
  act(() => inView?.(true));
  expect(dot()).toBeNull();
});
